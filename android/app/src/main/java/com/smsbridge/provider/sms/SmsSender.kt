package com.smsbridge.provider.sms

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.SmsManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * 문자 한 건을 보내고, 모든 조각의 전송 결과(sentIntent)가 올 때까지 기다린다.
 * 조각 하나라도 실패하면 실패. 60초 안에 결과가 다 안 오면 timeout.
 */
class SmsSender(private val context: Context) {

    data class Result(val ok: Boolean, val error: String?, val parts: Int)

    private class Pending(val parts: Int) {
        val results = IntArray(parts) { Int.MIN_VALUE }
        var received = 0
        val done = CompletableDeferred<IntArray>()
    }

    private val pending = ConcurrentHashMap<Int, Pending>()
    private val seq = AtomicInteger(1)
    private val requestCode = AtomicInteger(1)

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            val key = intent.getIntExtra(EXTRA_KEY, -1)
            val part = intent.getIntExtra(EXTRA_PART, -1)
            val p = pending[key] ?: return
            synchronized(p) {
                if (part !in 0 until p.parts || p.results[part] != Int.MIN_VALUE) return
                p.results[part] = resultCode
                p.received++
                if (p.received == p.parts) p.done.complete(p.results)
            }
        }
    }

    fun register() {
        val filter = IntentFilter(ACTION_SENT)
        if (Build.VERSION.SDK_INT >= 33) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            context.registerReceiver(receiver, filter)
        }
    }

    fun unregister() {
        runCatching { context.unregisterReceiver(receiver) }
        pending.values.forEach { it.done.cancel() }
        pending.clear()
    }

    suspend fun send(number: String, text: String, subId: Int?): Result {
        if (context.checkSelfPermission(Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) {
            return Result(false, "no_permission", 0)
        }
        val sms = try {
            smsManager(subId)
        } catch (e: Exception) {
            return Result(false, "no_sim", 0)
        }
        val parts: ArrayList<String> = try {
            sms.divideMessage(text)
        } catch (e: Exception) {
            return Result(false, "exception:${e.javaClass.simpleName}", 0)
        }
        if (parts.isEmpty()) return Result(false, "null_pdu", 0)

        val key = seq.getAndIncrement()
        val p = Pending(parts.size)
        pending[key] = p
        val intents = ArrayList<PendingIntent>(parts.size)
        for (i in parts.indices) {
            val intent = Intent(ACTION_SENT).setPackage(context.packageName)
                .putExtra(EXTRA_KEY, key)
                .putExtra(EXTRA_PART, i)
            intents += PendingIntent.getBroadcast(
                context,
                requestCode.getAndIncrement(),
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT,
            )
        }
        try {
            if (parts.size == 1) {
                sms.sendTextMessage(number, null, parts[0], intents[0], null)
            } else {
                sms.sendMultipartTextMessage(number, null, parts, intents, null)
            }
        } catch (e: SecurityException) {
            pending.remove(key)
            return Result(false, "no_permission", parts.size)
        } catch (e: IllegalArgumentException) {
            pending.remove(key)
            return Result(false, "invalid_number", parts.size)
        } catch (e: Exception) {
            pending.remove(key)
            return Result(false, "exception:${e.message ?: e.javaClass.simpleName}", parts.size)
        }

        val results = withTimeoutOrNull(RESULT_TIMEOUT_MS) { p.done.await() }
        pending.remove(key)
        if (results == null) return Result(false, "timeout", parts.size)
        val bad = results.firstOrNull { it != Activity.RESULT_OK }
        return if (bad == null) Result(true, null, parts.size) else Result(false, describe(bad), parts.size)
    }

    @Suppress("DEPRECATION")
    private fun smsManager(subId: Int?): SmsManager {
        return if (Build.VERSION.SDK_INT >= 31) {
            val base = context.getSystemService(SmsManager::class.java)
            if (subId != null && subId >= 0) base.createForSubscriptionId(subId) else base
        } else {
            if (subId != null && subId >= 0) SmsManager.getSmsManagerForSubscriptionId(subId) else SmsManager.getDefault()
        }
    }

    companion object {
        private const val ACTION_SENT = "com.smsbridge.provider.SMS_SENT"
        private const val EXTRA_KEY = "key"
        private const val EXTRA_PART = "part"
        const val RESULT_TIMEOUT_MS = 60_000L

        fun describe(code: Int): String = when (code) {
            SmsManager.RESULT_ERROR_GENERIC_FAILURE -> "generic"
            SmsManager.RESULT_ERROR_RADIO_OFF -> "radio_off"
            SmsManager.RESULT_ERROR_NULL_PDU -> "null_pdu"
            SmsManager.RESULT_ERROR_NO_SERVICE -> "no_service"
            SmsManager.RESULT_ERROR_LIMIT_EXCEEDED -> "limit_exceeded"
            else -> "code:$code"
        }
    }
}
