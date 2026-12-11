package com.smsbridge.provider.sms

import android.content.Context
import android.os.PowerManager
import com.smsbridge.provider.conn.Protocol
import com.smsbridge.provider.data.JobRow
import com.smsbridge.provider.data.JobStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * 발송 큐. 한 번에 작업 하나를 순서대로, 간격을 두고 보낸다.
 * 모든 함수는 서비스의 단일 스레드 scope 안에서 불린다 (동시 접근 없음).
 *
 * @param report 연결돼 있으면 PC 로 보낼 메시지. 끊겨 있으면 버려지고, 다시 붙을 때 hello.job 으로 맞춘다.
 * @param onProgress 알림 · 화면 표시용
 */
class SmsQueue(
    context: Context,
    private val store: JobStore,
    private val sender: SmsSender,
    private val mms: MmsSender,
    private val scope: CoroutineScope,
    private val report: (String) -> Unit,
    private val onProgress: (String?) -> Unit,
) {
    private var loop: Job? = null
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private val wakeLock: PowerManager.WakeLock =
        (context.getSystemService(Context.POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SmsBridge:queue")
            .apply { setReferenceCounted(false) }

    /** 서비스 시작 때: 전송 도중 죽은 건 정리, 진행 중이던 작업은 PC 가 다시 붙을 때까지 멈춤 */
    fun recover() {
        val job = store.activeJob() ?: return
        store.failStuckSending(job.id)
        if (job.state == Protocol.RUNNING) store.updateJobState(job.id, Protocol.PAUSED)
        publishProgress(job.id)
    }

    /** 지금 보내고 있는 작업이 있나 (시험 발송을 막을 때) */
    fun busy(): Boolean = loop?.isActive == true

    fun snapshot(): JSONObject? = store.activeJob()?.let { store.snapshot(it) }

    fun start(cmd: Protocol.Command.JobStart) {
        val active = store.activeJob()
        if (active != null) {
            if (active.id == cmd.jobId) {
                sendJobState(active.id, active.state) // 같은 명령이 두 번 온 경우
                return
            }
            report(Protocol.error("job_busy", "폰에 끝나지 않은 작업이 있습니다 (${active.id})", cmd.jobId))
            return
        }
        if (cmd.items.isEmpty()) {
            report(Protocol.error("bad_request", "items is empty", cmd.jobId))
            return
        }
        if (store.job(cmd.jobId) != null) {
            report(Protocol.error("bad_request", "jobId already used", cmd.jobId))
            return
        }
        store.insertJob(JobRow(cmd.jobId, Protocol.RUNNING, cmd.intervalMs, cmd.subId, System.currentTimeMillis()), cmd.items)
        sendJobState(cmd.jobId, Protocol.RUNNING)
        launchLoop(cmd.jobId)
    }

    fun pause(jobId: String) {
        val job = activeOrError(jobId) ?: return
        if (job.state != Protocol.RUNNING) return sendJobState(job.id, job.state)
        store.updateJobState(job.id, Protocol.PAUSED)
        sendJobState(job.id, Protocol.PAUSED)
        wake.trySend(Unit)
    }

    fun resume(jobId: String) {
        val job = activeOrError(jobId) ?: return
        if (job.state != Protocol.PAUSED) return sendJobState(job.id, job.state)
        store.updateJobState(job.id, Protocol.RUNNING)
        sendJobState(job.id, Protocol.RUNNING)
        launchLoop(job.id)
    }

    fun cancel(jobId: String) {
        val job = activeOrError(jobId) ?: return
        for (id in store.cancelQueued(job.id)) {
            report(Protocol.itemStatus(job.id, id, Protocol.CANCELLED, null, null))
        }
        store.updateJobState(job.id, Protocol.CANCELLED)
        sendJobState(job.id, Protocol.CANCELLED)
        wake.trySend(Unit)
    }

    /** USB 가 빠지는 등 PC 와 끊기면 멈춘다 (다시 붙으면 PC 화면에서 "이어서 보내기"). */
    fun onDisconnected() {
        val job = store.activeJob() ?: return
        if (job.state == Protocol.RUNNING) {
            store.updateJobState(job.id, Protocol.PAUSED)
            wake.trySend(Unit)
            publishProgress(job.id)
        }
    }

    fun shutdown() {
        loop?.cancel()
        if (wakeLock.isHeld) wakeLock.release()
    }

    private fun activeOrError(jobId: String): JobRow? {
        val job = store.activeJob()
        if (job == null || job.id != jobId) {
            report(Protocol.error("job_unknown", "진행 중인 작업이 아닙니다", jobId))
            return null
        }
        return job
    }

    private fun launchLoop(jobId: String) {
        if (loop?.isActive == true) return
        loop = scope.launch {
            wakeLock.acquire(6 * 60 * 60 * 1000L)
            try {
                while (true) {
                    val job = store.job(jobId) ?: break
                    if (job.state != Protocol.RUNNING) break
                    val item = store.nextQueued(jobId)
                    if (item == null) {
                        store.updateJobState(jobId, Protocol.DONE)
                        sendJobState(jobId, Protocol.DONE)
                        break
                    }
                    store.updateItem(jobId, item.itemId, Protocol.SENDING, null, null)
                    report(Protocol.itemStatus(jobId, item.itemId, Protocol.SENDING, null, null))
                    publishProgress(jobId)

                    if (item.kind == Protocol.KIND_MMS) {
                        val r = mms.send(item.number, item.text, item.subject, job.subId)
                        val status = if (r.ok) Protocol.SENT else Protocol.FAILED
                        store.updateItem(jobId, item.itemId, status, r.error, 1)
                        report(Protocol.itemStatus(jobId, item.itemId, status, r.error, 1, r.toJson()))
                    } else {
                        val r = sender.send(item.number, item.text, job.subId)
                        val status = if (r.ok) Protocol.SENT else Protocol.FAILED
                        store.updateItem(jobId, item.itemId, status, r.error, r.parts.takeIf { it > 0 })
                        report(Protocol.itemStatus(jobId, item.itemId, status, r.error, r.parts.takeIf { it > 0 }))
                    }
                    publishProgress(jobId)

                    if (store.nextQueued(jobId) != null) {
                        // 간격 대기. 일시정지 · 취소가 오면 바로 깨어난다.
                        while (wake.tryReceive().isSuccess) Unit
                        withTimeoutOrNull(job.intervalMs) { wake.receive() }
                    }
                }
            } finally {
                if (wakeLock.isHeld) wakeLock.release()
                publishProgress(jobId)
            }
        }
    }

    private fun sendJobState(jobId: String, state: String) {
        val c = store.counts(jobId)
        report(Protocol.jobState(jobId, state, c.sent, c.failed, c.total))
        publishProgress(jobId)
    }

    private fun publishProgress(jobId: String) {
        val job = store.job(jobId) ?: return onProgress(null)
        val c = store.counts(jobId)
        val label = when (job.state) {
            Protocol.RUNNING -> "보내는 중"
            Protocol.PAUSED -> "일시정지"
            Protocol.DONE -> "완료"
            Protocol.CANCELLED -> "취소됨"
            else -> job.state
        }
        onProgress("$label · ${c.sent + c.failed}/${c.total} (실패 ${c.failed})")
    }
}
