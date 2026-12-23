package com.smsbridge.provider

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import com.smsbridge.provider.conn.BridgeClient
import com.smsbridge.provider.conn.Protocol
import com.smsbridge.provider.data.JobStore
import com.smsbridge.provider.sim.SimSelector
import com.smsbridge.provider.sms.MmsSender
import com.smsbridge.provider.sms.SmsQueue
import com.smsbridge.provider.sms.SmsHistory
import com.smsbridge.provider.sms.SmsInbox
import com.smsbridge.provider.sms.SmsSender
import com.smsbridge.provider.ui.StatusActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * PC 와 연결을 유지하며 PC 가 보낸 작업을 발송하는 포그라운드 서비스.
 * PC 가 adb 셸로 시작한다: am start-foreground-service -n com.smsbridge.provider/.BridgeService --es token <토큰> --ei port 47000
 */
class BridgeService : Service() {

    data class Status(val running: Boolean, val connected: Boolean, val message: String, val job: String?)

    companion object {
        private const val TAG = "SmsBridge"
        private const val CHANNEL = "bridge"
        private const val NOTIFY_ID = 1
        const val EXTRA_TOKEN = "token"
        const val EXTRA_PORT = "port"
        const val ACTION_STOP = "com.smsbridge.provider.STOP"
        private const val GIVE_UP_AFTER_MS = 30 * 60 * 1000L // 30분 동안 PC 가 없으면 스스로 멈춘다

        private val _status = MutableStateFlow(Status(false, false, "PC 앱에서 연결해 주세요", null))
        val status: StateFlow<Status> = _status
    }

    private val dispatcher = Executors.newSingleThreadExecutor { r -> Thread(r, "bridge") }.asCoroutineDispatcher()
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)

    private lateinit var store: JobStore
    private lateinit var sender: SmsSender
    private lateinit var mms: MmsSender
    private lateinit var queue: SmsQueue
    private lateinit var client: BridgeClient
    private var token: String? = null
    private var jobLine: String? = null
    private var giveUpJob: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
        goForeground("시작하는 중")
        store = JobStore(this)
        sender = SmsSender(this).also { it.register() }
        mms = MmsSender(this).also { it.register() }
        queue = SmsQueue(this, store, sender, mms, scope, report = { client.send(it) }, onProgress = { line ->
            jobLine = line
            refresh()
        })
        client = BridgeClient(scope, onOpen = ::onOpen, onMessage = ::onMessage, onDisconnected = ::onDisconnected)
        scope.launch { queue.recover() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // startForegroundService() 로 시작됐으면 매번 5초 안에 startForeground 를 불러야 한다.
        goForeground(if (client.connected) "PC와 연결됨" else "PC 연결 중")
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        val newToken = intent?.getStringExtra(EXTRA_TOKEN)
        val port = intent?.getIntExtra(EXTRA_PORT, 47000) ?: 47000
        if (newToken.isNullOrBlank()) {
            if (token == null) {
                // 토큰은 PC(adb 셸)만 줄 수 있다. 없으면 할 일이 없다.
                _status.value = Status(false, false, "PC 앱에서 연결해 주세요", null)
                stopSelf()
            }
            return START_NOT_STICKY
        }
        scope.launch {
            token = newToken
            giveUpJob?.cancel()
            client.stop()
            client.connect(port)
            update(false, "PC 연결 중")
        }
        // 시스템이 서비스를 죽였다 살리면 같은 인텐트(토큰 포함)를 다시 넘겨준다.
        return START_REDELIVER_INTENT
    }

    override fun onDestroy() {
        _status.value = Status(false, false, "꺼짐 · PC 앱에서 다시 연결해 주세요", null)
        // 정리는 bridge 스레드에서 끝까지 하고 scope 를 닫는다.
        scope.launch {
            client.stop()
            queue.shutdown()
            sender.unregister()
            mms.unregister()
            store.close()
            scope.cancel()
            dispatcher.close()
        }
        super.onDestroy()
    }

    // ---- 연결 ----

    private fun onOpen() {
        val t = token ?: return client.stop()
        val hello = Protocol.hello(
            token = t,
            device = Protocol.DeviceInfo(
                manufacturer = Build.MANUFACTURER,
                model = Build.MODEL,
                androidVersion = Build.VERSION.RELEASE,
                sdkInt = Build.VERSION.SDK_INT,
                appVersionCode = BuildConfig.VERSION_CODE,
                appVersionName = BuildConfig.VERSION_NAME,
            ),
            sims = SimSelector.list(this),
            permissions = Protocol.Permissions(
                sendSms = granted(Manifest.permission.SEND_SMS),
                readPhoneState = granted(Manifest.permission.READ_PHONE_STATE),
                postNotifications = Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS),
                readSms = granted(Manifest.permission.READ_SMS),
            ),
            job = queue.snapshot(),
        )
        client.send(hello)
        update(false, "PC 확인 중")
    }

    private fun onMessage(text: String) {
        val cmd = try {
            Protocol.parse(text)
        } catch (e: Exception) {
            Log.w(TAG, "bad message", e)
            client.send(Protocol.error("bad_request", e.message ?: "parse error"))
            return
        }
        when (cmd) {
            is Protocol.Command.Welcome -> {
                giveUpJob?.cancel()
                update(true, "PC와 연결됨")
            }
            is Protocol.Command.JobStart -> queue.start(cmd)
            is Protocol.Command.JobPause -> queue.pause(cmd.jobId)
            is Protocol.Command.JobResume -> queue.resume(cmd.jobId)
            is Protocol.Command.JobCancel -> queue.cancel(cmd.jobId)
            is Protocol.Command.Ping -> client.send(Protocol.pong(cmd.t))
            is Protocol.Command.HistoryQuery -> {
                // 기록이 많으면 몇 초 걸린다. 발송 큐 · ping 을 막지 않게 bridge 스레드 밖에서 읽는다.
                scope.launch(Dispatchers.IO) {
                    val r = SmsHistory(this@BridgeService).query(cmd.numbers, cmd.sinceMs, cmd.perNumber)
                    client.send(Protocol.historyResult(cmd.reqId, r))
                }
            }
            is Protocol.Command.InboxQuery -> {
                scope.launch(Dispatchers.IO) {
                    val r = SmsInbox(this@BridgeService).query(cmd.sinceMs, cmd.limit, cmd.read)
                    client.send(Protocol.inboxResult(cmd.reqId, r))
                }
            }
            is Protocol.Command.MmsCheck -> {
                // 시험 발송은 발송 큐와 섞이지 않게: 작업이 돌고 있으면 보내지 않는다 (PC 도 막지만 한 번 더)
                scope.launch {
                    val test = cmd.test?.let { t ->
                        if (queue.busy()) {
                            JSONObject().put("ok", false).put("error", "job_running").put("number", t.number).put("at", System.currentTimeMillis())
                        } else {
                            mms.send(t.number, t.text, t.subject, cmd.subId).toJson()
                        }
                    }
                    val status = withContext(Dispatchers.IO) { mms.status(cmd.subId) }
                    client.send(Protocol.mmsStatus(cmd.reqId, status, test))
                }
            }
            is Protocol.Command.SessionClose -> {
                client.stop()
                stopSelf()
            }
            is Protocol.Command.Error -> {
                Log.w(TAG, "pc error ${cmd.code}: ${cmd.message}")
                if (cmd.code == "bad_token" || cmd.code == "bad_protocol") {
                    // PC 앱이 다시 켜져 토큰이 바뀐 경우 등. PC 가 곧 새 토큰으로 서비스를 다시 시작해 주므로
                    // 여기서 stopSelf 하지 않고 재접속만 멈춘다 (stopSelf 하면 막 도착한 새 시작 명령까지 끝내 버릴 수 있다).
                    client.stop()
                    update(false, if (cmd.code == "bad_token") "PC가 연결을 거부함 · PC 앱에서 다시 연결해 주세요" else "PC 앱과 버전이 맞지 않습니다")
                    giveUpJob?.cancel()
                    giveUpJob = scope.launch {
                        delay(GIVE_UP_AFTER_MS)
                        if (!client.connected) stopSelf()
                    }
                }
            }
            is Protocol.Command.Unknown -> Unit
        }
    }

    private fun onDisconnected() {
        queue.onDisconnected()
        update(false, "PC 연결 끊김 · 다시 연결 중")
        giveUpJob?.cancel()
        giveUpJob = scope.launch {
            delay(GIVE_UP_AFTER_MS)
            if (!client.connected) {
                client.stop()
                stopSelf()
            }
        }
    }

    // ---- 표시 ----

    private fun update(connected: Boolean, message: String) {
        _status.value = Status(true, connected, message, jobLine)
        refresh()
    }

    private fun refresh() {
        val s = _status.value.copy(job = jobLine)
        _status.value = s
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIFY_ID, buildNotification(s.message, jobLine))
    }

    private fun goForeground(message: String) {
        val n = buildNotification(message, jobLine)
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFY_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            } else {
                startForeground(NOTIFY_ID, n)
            }
        } catch (e: Exception) {
            Log.e(TAG, "startForeground failed", e)
            stopSelf()
        }
    }

    private fun buildNotification(message: String, job: String?): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, StatusActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_bridge)
            .setContentTitle(message)
            .setContentText(job ?: "PC에서 보낼 문자를 기다리는 중")
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()
    }

    private fun createChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.channel_name), NotificationManager.IMPORTANCE_LOW),
        )
    }

    private fun granted(p: String) = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED
}

/** 화면에서 서비스 멈추기 */
fun stopBridge(context: Context) {
    context.startService(Intent(context, BridgeService::class.java).setAction(BridgeService.ACTION_STOP))
}
