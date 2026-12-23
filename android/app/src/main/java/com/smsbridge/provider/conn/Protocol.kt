package com.smsbridge.provider.conn

import com.smsbridge.provider.sms.SmsHistory
import com.smsbridge.provider.sms.SmsInbox
import org.json.JSONArray
import org.json.JSONObject

/**
 * protocol/PROTOCOL.md 의 폰 쪽 구현. PC 쪽 정의는 desktop/src/shared/protocol.ts.
 */
object Protocol {
    const val VERSION = 1

    // item / job 상태 문자열
    const val QUEUED = "queued"
    const val SENDING = "sending"
    const val SENT = "sent"
    const val FAILED = "failed"
    const val CANCELLED = "cancelled"

    const val RUNNING = "running"
    const val PAUSED = "paused"
    const val DONE = "done"

    // 문자 종류
    const val KIND_SMS = "sms"
    const val KIND_MMS = "mms"

    /** hello.features: 이 폰 앱이 할 줄 아는 것. mms = 장문 발송 · 점검, inbox = 안 읽은 문자 조회 */
    val FEATURES = listOf("mms", "inbox")

    data class DeviceInfo(
        val manufacturer: String,
        val model: String,
        val androidVersion: String,
        val sdkInt: Int,
        val appVersionCode: Int,
        val appVersionName: String,
    )

    data class Sim(val subId: Int, val slot: Int, val carrier: String, val displayName: String)

    data class Permissions(val sendSms: Boolean, val readPhoneState: Boolean, val postNotifications: Boolean, val readSms: Boolean)

    data class StartItem(val id: String, val number: String, val text: String, val kind: String = KIND_SMS, val subject: String? = null)

    /** 장문 점검과 함께 보낼 시험 발송 */
    data class MmsTest(val number: String, val text: String, val subject: String?)

    /** PC 에서 온 명령 */
    sealed class Command {
        data object Welcome : Command()
        data class JobStart(val jobId: String, val items: List<StartItem>, val intervalMs: Long, val subId: Int?) : Command()
        data class JobPause(val jobId: String) : Command()
        data class JobResume(val jobId: String) : Command()
        data class JobCancel(val jobId: String) : Command()
        data object SessionClose : Command()
        data class Ping(val t: Long) : Command()
        data class HistoryQuery(val reqId: String, val numbers: List<String>, val sinceMs: Long, val perNumber: Int) : Command()
        data class MmsCheck(val reqId: String, val subId: Int?, val test: MmsTest?) : Command()
        data class InboxQuery(val reqId: String, val sinceMs: Long, val limit: Int, val read: String) : Command()
        data class Error(val code: String, val message: String) : Command()
        data class Unknown(val type: String) : Command()
    }

    fun parse(text: String): Command {
        val o = JSONObject(text)
        return when (val type = o.optString("type")) {
            "welcome" -> Command.Welcome
            "job.start" -> {
                val arr = o.getJSONArray("items")
                val items = (0 until arr.length()).map { i ->
                    val item = arr.getJSONObject(i)
                    StartItem(
                        id = item.getString("id"),
                        number = item.getString("number"),
                        text = item.getString("text"),
                        kind = if (item.optString("kind") == KIND_MMS) KIND_MMS else KIND_SMS,
                        subject = item.optString("subject").takeIf { it.isNotBlank() },
                    )
                }
                Command.JobStart(
                    jobId = o.getString("jobId"),
                    items = items,
                    intervalMs = o.optLong("intervalMs", 5000L).coerceAtLeast(1000L),
                    subId = if (o.has("subId") && !o.isNull("subId")) o.getInt("subId") else null,
                )
            }
            "job.pause" -> Command.JobPause(o.getString("jobId"))
            "job.resume" -> Command.JobResume(o.getString("jobId"))
            "job.cancel" -> Command.JobCancel(o.getString("jobId"))
            "session.close" -> Command.SessionClose
            "ping" -> Command.Ping(o.optLong("t"))
            "history.query" -> {
                val arr = o.getJSONArray("numbers")
                Command.HistoryQuery(
                    reqId = o.getString("reqId"),
                    numbers = (0 until arr.length()).map { arr.getString(it) },
                    sinceMs = o.optLong("sinceMs", 0L).coerceAtLeast(0L),
                    perNumber = o.optInt("perNumber", 5),
                )
            }
            "mms.check" -> {
                val t = o.optJSONObject("test")
                Command.MmsCheck(
                    reqId = o.getString("reqId"),
                    subId = if (o.has("subId") && !o.isNull("subId")) o.getInt("subId") else null,
                    test = t?.let { MmsTest(it.getString("number"), it.getString("text"), it.optString("subject").takeIf { s -> s.isNotBlank() }) },
                )
            }
            "inbox.query" -> Command.InboxQuery(
                reqId = o.getString("reqId"),
                sinceMs = o.optLong("sinceMs", 0L).coerceAtLeast(0L),
                limit = o.optInt("limit", 200),
                read = SmsInbox.scope(o.optString("read")),
            )
            "error" -> Command.Error(o.optString("code"), o.optString("message"))
            else -> Command.Unknown(type)
        }
    }

    // ---- 폰 → PC ----

    fun hello(
        token: String,
        device: DeviceInfo,
        sims: List<Sim>,
        permissions: Permissions,
        job: JSONObject?,
    ): String = JSONObject()
        .put("type", "hello")
        .put("token", token)
        .put("protocol", VERSION)
        .put(
            "device",
            JSONObject()
                .put("manufacturer", device.manufacturer)
                .put("model", device.model)
                .put("androidVersion", device.androidVersion)
                .put("sdkInt", device.sdkInt)
                .put("appVersionCode", device.appVersionCode)
                .put("appVersionName", device.appVersionName),
        )
        .put(
            "sims",
            JSONArray().apply {
                sims.forEach {
                    put(
                        JSONObject().put("subId", it.subId).put("slot", it.slot)
                            .put("carrier", it.carrier).put("displayName", it.displayName),
                    )
                }
            },
        )
        .put(
            "permissions",
            JSONObject()
                .put("sendSms", permissions.sendSms)
                .put("readPhoneState", permissions.readPhoneState)
                .put("postNotifications", permissions.postNotifications)
                .put("readSms", permissions.readSms),
        )
        .put("features", JSONArray(FEATURES))
        .put("job", job ?: JSONObject.NULL)
        .toString()

    fun itemStatus(jobId: String, itemId: String, status: String, error: String?, parts: Int?, mms: JSONObject? = null): String =
        JSONObject()
            .put("type", "item.status")
            .put("jobId", jobId)
            .put("itemId", itemId)
            .put("status", status)
            .apply {
                if (error != null) put("error", error)
                if (parts != null) put("parts", parts)
                if (mms != null) put("mms", mms)
            }
            .toString()

    /** 장문 점검 결과 (PROTOCOL.md 6절). status 는 MmsSender.status() 가 만든 값, test 는 시험 발송 결과 */
    fun mmsStatus(reqId: String, status: JSONObject, test: JSONObject?): String =
        JSONObject(status.toString())
            .put("type", "mms.status")
            .put("reqId", reqId)
            .apply { if (test != null) put("test", test) }
            .toString()

    fun jobState(jobId: String, state: String, sent: Int, failed: Int, total: Int): String =
        JSONObject()
            .put("type", "job.state")
            .put("jobId", jobId)
            .put("state", state)
            .put("sent", sent)
            .put("failed", failed)
            .put("total", total)
            .toString()

    fun historyResult(reqId: String, r: SmsHistory.Result): String {
        val sources = JSONObject()
        r.sources.forEach { (name, s) ->
            sources.put(name, JSONObject().put("state", s.state).put("count", s.count).apply { if (s.detail != null) put("detail", s.detail) })
        }
        val items = JSONArray()
        r.items.forEach { a ->
            val msgs = JSONArray()
            a.latest().forEach { m -> msgs.put(JSONObject().put("at", m.at).put("dir", m.dir).put("kind", m.kind).put("body", m.body)) }
            items.put(
                JSONObject().put("number", a.number).put("total", a.total).put("inbound", a.inbound).put("outbound", a.outbound)
                    .apply { if (a.lastAt > 0) put("lastAt", a.lastAt) }
                    .put("messages", msgs),
            )
        }
        return JSONObject().put("type", "history.result").put("reqId", reqId).put("sources", sources).put("items", items).toString()
    }

    fun inboxResult(reqId: String, r: SmsInbox.Result): String {
        val sources = JSONObject()
        r.sources.forEach { (name, s) ->
            sources.put(name, JSONObject().put("state", s.state).put("count", s.count).apply { if (s.detail != null) put("detail", s.detail) })
        }
        val items = JSONArray()
        r.items.forEach { m ->
            items.put(JSONObject().put("id", m.id).put("number", m.number).put("at", m.at).put("kind", m.kind).put("body", m.body).put("read", m.read).apply { if (m.name != null) put("name", m.name) })
        }
        return JSONObject().put("type", "inbox.result").put("reqId", reqId).put("read", r.read).put("contacts", r.contacts).put("sources", sources).put("items", items).toString()
    }

    fun pong(t: Long): String = JSONObject().put("type", "pong").put("t", t).toString()

    fun error(code: String, message: String, jobId: String? = null): String =
        JSONObject().put("type", "error").put("code", code).put("message", message)
            .apply { if (jobId != null) put("jobId", jobId) }
            .toString()
}
