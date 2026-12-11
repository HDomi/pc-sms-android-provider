package com.smsbridge.provider.sms

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.provider.Telephony
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.File
import java.util.Calendar
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * 장문(LMS) 한 통을 MMS 로 보내고 결과를 기다린다 (protocol/PROTOCOL.md 6절).
 *
 * 결과는 세 겹으로 확인한다.
 * 1) 폰의 전송 결과 코드 (sentIntent resultCode): 데이터망 · APN · 통신사 MMS 서버 연결 문제
 * 2) 통신사 MMS 서버의 답(m-send-conf 의 Response-Status): 0x80 이 아니면 통신사가 거부 (한도 · 스팸 차단 등)
 * 3) 보낸 문자함 기록: 기본 문자 앱이 아닌 앱이 보낸 MMS 를 시스템이 보낸 문자함에 남겼는지
 */
class MmsSender(private val context: Context) {

    data class Result(
        val ok: Boolean,
        val error: String?,
        /** 통신사 서버 답 (예: "80"). 답을 못 받았으면 null */
        val carrier: String?,
        val http: Int?,
        /** 보낸 문자함에 남았는지. 확인 못 하면 null */
        val recorded: Boolean?,
        val at: Long = System.currentTimeMillis(),
        val number: String = "",
    ) {
        fun toJson(): JSONObject = JSONObject().put("ok", ok).put("at", at).put("number", number).apply {
            if (error != null) put("error", error)
            if (carrier != null) put("carrier", carrier)
            if (http != null) put("http", http)
            if (recorded != null) put("recorded", recorded)
        }
    }

    private class Pending {
        val done = CompletableDeferred<Triple<Int, Int?, ByteArray?>>()
    }

    private val pending = ConcurrentHashMap<Int, Pending>()
    private val seq = AtomicInteger(1)

    /** 마지막으로 보낸 장문 결과 (점검 화면용) */
    @Volatile
    var last: Result? = null
        private set

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            val key = intent.getIntExtra(EXTRA_KEY, -1)
            val p = pending[key] ?: return
            val http = if (intent.hasExtra(EXTRA_MMS_HTTP_STATUS)) intent.getIntExtra(EXTRA_MMS_HTTP_STATUS, 0) else null
            val data = intent.getByteArrayExtra(EXTRA_MMS_DATA)
            p.done.complete(Triple(resultCode, http, data))
        }
    }

    fun register() {
        val filter = IntentFilter(ACTION_MMS_SENT)
        if (Build.VERSION.SDK_INT >= 33) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            context.registerReceiver(receiver, filter)
        }
        // 지난번에 남은 PDU 파일 정리
        MmsFileProvider.dir(context).listFiles()?.forEach { it.delete() }
    }

    fun unregister() {
        runCatching { context.unregisterReceiver(receiver) }
        pending.values.forEach { it.done.cancel() }
        pending.clear()
    }

    suspend fun send(number: String, text: String, subject: String?, subId: Int?): Result {
        val r = doSend(number, text, subject, subId).copy(number = number)
        last = r
        return r
    }

    private suspend fun doSend(number: String, text: String, subject: String?, subId: Int?): Result {
        if (context.checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            return Result(false, "no_permission", null, null, null)
        }
        val sub = resolveSubId(subId)
        val sms = try {
            smsManager(sub)
        } catch (e: Exception) {
            return Result(false, "no_sim", null, null, null)
        }
        val key = seq.getAndIncrement()
        val name = "m${System.currentTimeMillis()}_$key.pdu"
        val file = File(MmsFileProvider.dir(context), name)
        try {
            file.writeBytes(MmsPdu.sendReq(number, text, subject, "T" + java.lang.Long.toHexString(System.currentTimeMillis()) + key))
        } catch (e: Exception) {
            return Result(false, "null_pdu", null, null, null)
        }

        val p = Pending()
        pending[key] = p
        val intent = Intent(ACTION_MMS_SENT).setPackage(context.packageName).putExtra(EXTRA_KEY, key)
        // 통신사 서버의 답(EXTRA_MMS_DATA)을 시스템이 채워 넣어야 하므로 변경 가능한(MUTABLE) 인텐트여야 한다.
        val flags = PendingIntent.FLAG_ONE_SHOT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
        val sent = PendingIntent.getBroadcast(context, REQUEST_BASE + key, intent, flags)
        val startedAt = System.currentTimeMillis()
        try {
            sms.sendMultimediaMessage(context, MmsFileProvider.uri(name), null, null, sent)
        } catch (e: SecurityException) {
            pending.remove(key); file.delete()
            return Result(false, "no_permission", null, null, null)
        } catch (e: IllegalArgumentException) {
            pending.remove(key); file.delete()
            return Result(false, "invalid_number", null, null, null)
        } catch (e: Exception) {
            pending.remove(key); file.delete()
            return Result(false, "exception:${e.message ?: e.javaClass.simpleName}", null, null, null)
        }

        val res = withTimeoutOrNull(RESULT_TIMEOUT_MS) { p.done.await() }
        pending.remove(key)
        file.delete()
        if (res == null) return Result(false, "mms_timeout", null, null, recordedSince(number, startedAt))
        val (code, http, conf) = res
        val status = MmsPdu.responseStatus(conf)
        val carrier = status?.let { String.format("%02X", it) }
        if (code != Activity.RESULT_OK) {
            return Result(false, describe(code), carrier, http, null)
        }
        if (status != null && status != MmsPdu.RESPONSE_OK) {
            return Result(false, "mms_carrier:$carrier", carrier, http, recordedSince(number, startedAt))
        }
        return Result(true, null, carrier, http, recordedSince(number, startedAt))
    }

    /** 보낸 문자함(content://mms, msg_box=2)에 이 번호로 방금 보낸 장문이 생겼는지. 시스템이 늦게 쓰므로 몇 초 기다린다. */
    private suspend fun recordedSince(number: String, sinceMs: Long): Boolean? {
        if (context.checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) return null
        val want = SmsHistory.key(number) ?: return null
        repeat(4) { attempt ->
            if (attempt > 0) delay(1000)
            try {
                val found = context.contentResolver.query(
                    Uri.parse("content://mms"), arrayOf("_id"),
                    "msg_box IN (2, 4) AND date >= ?", arrayOf(((sinceMs / 1000) - 5).toString()), "date DESC",
                )?.use { c ->
                    var hit = false
                    while (!hit && c.moveToNext()) {
                        val id = c.getLong(0)
                        context.contentResolver.query(Uri.parse("content://mms/$id/addr"), arrayOf("address", "type"), null, null, null)?.use { a ->
                            while (a.moveToNext()) {
                                if (a.getInt(1) == ADDR_TO && SmsHistory.key(a.getString(0)) == want) { hit = true; break }
                            }
                        }
                    }
                    hit
                } ?: return null
                if (found) return true
            } catch (e: Exception) {
                Log.w(TAG, "sent box check failed", e)
                return null
            }
        }
        return false
    }

    /** 장문 점검 (PROTOCOL.md 6절 mms.status). 보내기 전에 화면에서 문제를 미리 본다. */
    fun status(subId: Int?): JSONObject {
        val o = JSONObject()
        val sub = resolveSubId(subId)
        if (sub != null) o.put("subId", sub)
        o.put("airplane", Settings.Global.getInt(context.contentResolver, Settings.Global.AIRPLANE_MODE_ON, 0) == 1)
        runCatching {
            val tm = context.getSystemService(TelephonyManager::class.java)
            val t = if (sub != null) tm.createForSubscriptionId(sub) else tm
            o.put("mobileData", t.isDataEnabled)
        }.onFailure { o.put("mobileDataError", it.javaClass.simpleName) }
        runCatching {
            val cm = context.getSystemService(ConnectivityManager::class.java)
            val caps = cm.getNetworkCapabilities(cm.activeNetwork)
            o.put("wifi", caps?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true)
        }
        runCatching {
            @Suppress("DEPRECATION")
            val cfg = smsManager(sub).carrierConfigValues
            if (cfg.containsKey(SmsManager.MMS_CONFIG_MMS_ENABLED)) o.put("mmsEnabled", cfg.getBoolean(SmsManager.MMS_CONFIG_MMS_ENABLED))
            if (cfg.containsKey(SmsManager.MMS_CONFIG_MAX_MESSAGE_SIZE)) o.put("maxSize", cfg.getInt(SmsManager.MMS_CONFIG_MAX_MESSAGE_SIZE))
        }
        runCatching { o.put("defaultSmsApp", Telephony.Sms.getDefaultSmsPackage(context) ?: "") }
        if (context.checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED) {
            val today = Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
            }.timeInMillis
            count("content://sms", "type = 2 AND date >= ?", today.toString())?.let { o.put("smsSentToday", it) }
            count("content://mms", "msg_box = 2 AND date >= ?", (today / 1000).toString())?.let { o.put("mmsSentToday", it) }
        }
        last?.let { o.put("last", it.toJson()) }
        return o
    }

    private fun count(uri: String, sel: String, arg: String): Int? = try {
        context.contentResolver.query(Uri.parse(uri), arrayOf("_id"), sel, arrayOf(arg), null)?.use { it.count }
    } catch (e: Exception) {
        null
    }

    /** subId 를 안 줬으면 문자 기본 SIM. MMS 는 SIM 을 정해야 데이터망을 고를 수 있다. */
    private fun resolveSubId(subId: Int?): Int? {
        if (subId != null && subId >= 0) return subId
        val d = SubscriptionManager.getDefaultSmsSubscriptionId()
        return d.takeIf { it != SubscriptionManager.INVALID_SUBSCRIPTION_ID }
    }

    @Suppress("DEPRECATION")
    private fun smsManager(subId: Int?): SmsManager {
        return if (Build.VERSION.SDK_INT >= 31) {
            val base = context.getSystemService(SmsManager::class.java)
            if (subId != null) base.createForSubscriptionId(subId) else base
        } else {
            if (subId != null) SmsManager.getSmsManagerForSubscriptionId(subId) else SmsManager.getDefault()
        }
    }

    companion object {
        private const val TAG = "MmsSender"
        private const val ACTION_MMS_SENT = "com.smsbridge.provider.MMS_SENT"
        private const val EXTRA_KEY = "key"
        // SmsManager.EXTRA_MMS_DATA / EXTRA_MMS_HTTP_STATUS 와 같은 값
        private const val EXTRA_MMS_DATA = "android.telephony.extra.MMS_DATA"
        private const val EXTRA_MMS_HTTP_STATUS = "android.telephony.extra.MMS_HTTP_STATUS"
        private const val REQUEST_BASE = 100_000
        private const val ADDR_TO = 151
        /** MMS 는 데이터망을 여는 데 시간이 걸려 SMS(60초)보다 길게 기다린다 */
        const val RESULT_TIMEOUT_MS = 120_000L

        /** sentIntent resultCode → 오류 이름 (SmsManager.MMS_ERROR_*) */
        fun describe(code: Int): String = when (code) {
            1 -> "mms_unspecified"
            2 -> "mms_invalid_apn"
            3 -> "mms_unable_connect"
            4 -> "mms_http_failure"
            5 -> "mms_io_error"
            6 -> "mms_retry"
            7 -> "mms_configuration_error"
            8 -> "mms_no_data_network"
            9 -> "mms_invalid_subscription"
            10 -> "mms_inactive_subscription"
            11 -> "mms_data_disabled"
            12 -> "mms_disabled_by_carrier"
            else -> "code:$code"
        }
    }
}
