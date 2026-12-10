package com.smsbridge.provider.sms

import android.content.ContentResolver
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.util.Log

/**
 * 번호별 문자 기록을 모은다 (protocol/PROTOCOL.md 5절). 판정은 PC 가 하고, 여기서는 읽기만 한다.
 *
 * 저장소가 셋이라 따로 읽는다.
 * - sms: 일반 문자 (content://sms)
 * - mms: 장문(LMS) · 사진 문자 (content://mms). 한글은 조금만 길어도 장문이 되므로 꼭 읽어야 한다.
 *   번호는 대화방(thread) → 받는 사람 목록으로 찾고, 본문은 mms/part 의 text/plain 조각을 이어 붙인다.
 * - rcs: 채팅+ (삼성 content://im/chat). 제조사 · 버전마다 있는지, 칸 이름이 뭔지 달라서
 *   칸 이름을 보고 읽고, 못 읽으면 이유를 detail 에 남긴다 (실기기에서 PC 화면으로 확인).
 */
class SmsHistory(context: Context) {

    data class Msg(val at: Long, val dir: String, val kind: String, val body: String)
    data class Source(val state: String, val count: Int, val detail: String? = null)

    class Acc(val number: String, private val keep: Int) {
        var total = 0
        var inbound = 0
        var outbound = 0
        var lastAt = 0L
        private val msgs = ArrayList<Msg>()

        fun add(m: Msg) {
            total++
            if (m.dir == IN) inbound++ else outbound++
            if (m.at > lastAt) lastAt = m.at
            msgs += m
            if (msgs.size > keep * 4) trim()
        }

        fun latest(): List<Msg> {
            trim()
            return msgs
        }

        private fun trim() {
            msgs.sortByDescending { it.at }
            while (msgs.size > keep) msgs.removeAt(msgs.size - 1)
        }
    }

    class Result(val sources: Map<String, Source>, val items: List<Acc>)

    companion object {
        private const val TAG = "SmsHistory"
        const val IN = "in"
        const val OUT = "out"
        private const val MAX_BODY = 300
        private const val MMS_ADDR_FROM = 137
        private const val MMS_FALLBACK_LIMIT = 3000

        /**
         * 번호 비교용 키. 숫자만 남기고 +82 / 82 로 시작하면 국내 0 번호로 바꾼다.
         * PC 가 보낸 번호(01012345678)와 폰에 저장된 주소(+82 10-1234-5678 등)를 같은 키로 만든다.
         */
        fun key(raw: String?): String? {
            if (raw.isNullOrBlank()) return null
            var d = raw.filter { it.isDigit() }
            if (d.isEmpty()) return null
            val plus82 = raw.trim().startsWith("+82")
            if (plus82 || (d.startsWith("82") && d.length >= 11 && d[2] == '1')) {
                d = "0" + d.substring(2).trimStart('0')
            }
            return d
        }
    }

    private val cr: ContentResolver = context.contentResolver

    fun query(numbers: List<String>, sinceMs: Long, perNumber: Int): Result {
        val keep = perNumber.coerceIn(1, 20)
        val want = LinkedHashMap<String, Acc>()
        for (n in numbers) {
            val k = key(n) ?: continue
            want.getOrPut(k) { Acc(n, keep) }
        }
        val sources = linkedMapOf(
            "sms" to guarded("sms") { readSms(want, sinceMs) },
            "mms" to guarded("mms") { readMms(want, sinceMs) },
            "rcs" to guarded("rcs") { readRcs(want, sinceMs) },
        )
        return Result(sources, want.values.toList())
    }

    private fun guarded(name: String, block: () -> Source): Source = try {
        block()
    } catch (e: SecurityException) {
        Source("no_permission", 0, e.message?.take(200))
    } catch (e: IllegalArgumentException) {
        // 모르는 주소(Unknown URI): 이 폰에 그 저장소가 없음
        Source("unavailable", 0, e.message?.take(200))
    } catch (e: Exception) {
        Log.w(TAG, "$name read failed", e)
        Source("error", 0, "${e.javaClass.simpleName}: ${e.message}".take(200))
    }

    // ---- 일반 문자 ----

    private fun readSms(want: Map<String, Acc>, sinceMs: Long): Source {
        val c = query("content://sms", arrayOf("address", "body", "date", "type"), sinceMs.takeIf { it > 0 }?.let { "date >= ?" to it.toString() })
            ?: return Source("unavailable", 0)
        var count = 0
        c.use {
            val iAddr = it.getColumnIndexOrThrow("address")
            val iBody = it.getColumnIndexOrThrow("body")
            val iDate = it.getColumnIndexOrThrow("date")
            val iType = it.getColumnIndexOrThrow("type")
            while (it.moveToNext()) {
                count++
                val acc = want[key(it.getString(iAddr))] ?: continue
                // type: 1 받은 문자, 2 보낸 문자, 3 임시 저장, 4 보내는 중, 5 실패, 6 대기
                val dir = when (it.getInt(iType)) {
                    1 -> IN
                    3 -> continue
                    else -> OUT
                }
                acc.add(Msg(it.getLong(iDate), dir, "sms", clip(it.getString(iBody))))
            }
        }
        return Source("ok", count)
    }

    // ---- 장문(LMS) · 사진 문자 ----

    private fun readMms(want: Map<String, Acc>, sinceMs: Long): Source {
        val threads = threadRecipients()
        val sinceSec = sinceMs / 1000
        val c = query("content://mms", arrayOf("_id", "thread_id", "date", "msg_box"), sinceSec.takeIf { it > 0 }?.let { "date >= ?" to it.toString() })
            ?: return Source("unavailable", 0)

        class Pending(val id: Long, val at: Long, val dir: String, val accs: List<Acc>)
        val pending = ArrayList<Pending>()
        var count = 0
        var fallbackLookups = 0
        c.use {
            val iId = it.getColumnIndexOrThrow("_id")
            val iThread = it.getColumnIndexOrThrow("thread_id")
            val iDate = it.getColumnIndexOrThrow("date")
            val iBox = it.getColumnIndexOrThrow("msg_box")
            while (it.moveToNext()) {
                count++
                // msg_box: 1 받은 문자, 2 보낸 문자, 3 임시 저장, 4 보내는 중
                val dir = when (it.getInt(iBox)) {
                    1 -> IN
                    3 -> continue
                    else -> OUT
                }
                val id = it.getLong(iId)
                val recipients = threads?.get(it.getLong(iThread))
                val keys: List<String> = when {
                    // 1:1 대화방이면 방의 번호가 곧 상대 번호
                    recipients != null && recipients.size == 1 -> recipients
                    // 단체 방에서 받은 문자는 보낸 사람만, 보낸 문자는 방의 모든 사람
                    recipients != null && dir == OUT -> recipients
                    fallbackLookups < MMS_FALLBACK_LIMIT -> {
                        fallbackLookups++
                        mmsAddresses(id, if (dir == IN) MMS_ADDR_FROM else null)
                    }
                    else -> emptyList()
                }
                val accs = keys.mapNotNull { k -> want[k] }.distinct()
                if (accs.isNotEmpty()) pending += Pending(id, it.getLong(iDate) * 1000, dir, accs)
            }
        }
        val texts = mmsTexts(pending.map { it.id })
        for (p in pending) {
            val body = texts[p.id]?.takeIf { it.isNotBlank() } ?: "(사진 · 첨부 문자)"
            for (acc in p.accs) acc.add(Msg(p.at, p.dir, "mms", clip(body)))
        }
        val detail = if (threads == null) "대화방 목록을 못 읽어 문자마다 주소를 찾음" else null
        return Source("ok", count, detail)
    }

    /** 대화방 id → 받는 사람 번호 키 목록. 못 읽으면 null (그때는 문자마다 주소를 찾는다) */
    private fun threadRecipients(): Map<Long, List<String>>? {
        return try {
            readThreadRecipients()
        } catch (e: Exception) {
            Log.w(TAG, "thread recipients failed", e)
            null
        }
    }

    private fun readThreadRecipients(): Map<Long, List<String>>? {
        val addrById = HashMap<Long, String>()
        query("content://mms-sms/canonical-addresses", arrayOf("_id", "address"), null)?.use {
            val iId = it.getColumnIndexOrThrow("_id")
            val iAddr = it.getColumnIndexOrThrow("address")
            while (it.moveToNext()) key(it.getString(iAddr))?.let { k -> addrById[it.getLong(iId)] = k }
        } ?: return null
        val out = HashMap<Long, List<String>>()
        query("content://mms-sms/conversations?simple=true", arrayOf("_id", "recipient_ids"), null)?.use {
            val iId = it.getColumnIndexOrThrow("_id")
            val iRec = it.getColumnIndexOrThrow("recipient_ids")
            while (it.moveToNext()) {
                val ids = (it.getString(iRec) ?: "").split(' ').mapNotNull { s -> s.toLongOrNull() }
                out[it.getLong(iId)] = ids.mapNotNull { id -> addrById[id] }
            }
        } ?: return null
        return out
    }

    /** 장문 하나의 주소. type 137 = 보낸 사람, 151 = 받는 사람. type 이 null 이면 보낸 사람 빼고 모두 */
    private fun mmsAddresses(id: Long, type: Int?): List<String> {
        val c = cr.query(Uri.parse("content://mms/$id/addr"), arrayOf("address", "type"), null, null, null) ?: return emptyList()
        val out = ArrayList<String>()
        c.use {
            val iAddr = it.getColumnIndexOrThrow("address")
            val iType = it.getColumnIndexOrThrow("type")
            while (it.moveToNext()) {
                val t = it.getInt(iType)
                if (if (type != null) t == type else t != MMS_ADDR_FROM) key(it.getString(iAddr))?.let(out::add)
            }
        }
        return out
    }

    /** 장문 id → 본문 (text/plain 조각을 이어 붙임) */
    private fun mmsTexts(ids: List<Long>): Map<Long, String> {
        val out = HashMap<Long, StringBuilder>()
        for (chunk in ids.distinct().chunked(400)) {
            val sel = "ct = 'text/plain' AND mid IN (${chunk.joinToString(",")})"
            cr.query(Uri.parse("content://mms/part"), arrayOf("mid", "text"), sel, null, "seq")?.use {
                val iMid = it.getColumnIndexOrThrow("mid")
                val iText = it.getColumnIndexOrThrow("text")
                while (it.moveToNext()) {
                    val t = it.getString(iText) ?: continue
                    val sb = out.getOrPut(it.getLong(iMid)) { StringBuilder() }
                    if (sb.isNotEmpty()) sb.append('\n')
                    sb.append(t)
                }
            }
        }
        return out.mapValues { it.value.toString() }
    }

    // ---- 채팅+ (삼성 RCS) ----

    private fun readRcs(want: Map<String, Acc>, sinceMs: Long): Source {
        // 칸 이름을 미리 알 수 없어 전체 칸을 받아 이름으로 찾는다.
        val c = cr.query(Uri.parse("content://im/chat"), null, null, null, null)
            ?: return Source("unavailable", 0, "content://im/chat 없음 (삼성 채팅+ 저장소가 없는 폰)")
        var count = 0
        c.use {
            val cols = it.columnNames.toList()
            val iAddr = firstColumn(it, "address", "recipients", "remote_uri")
            val iBody = firstColumn(it, "body", "text", "content")
            val iDate = firstColumn(it, "date", "timestamp", "date_sent")
            val iType = firstColumn(it, "type", "message_type", "direction")
            if (iAddr < 0 || iBody < 0 || iDate < 0) {
                return Source("error", it.count, "칸을 못 찾음 · 칸: ${cols.joinToString(",").take(400)}")
            }
            while (it.moveToNext()) {
                var at = it.getLong(iDate)
                if (at in 1 until 100_000_000_000L) at *= 1000 // 초 단위로 저장된 폰
                if (sinceMs > 0 && at < sinceMs) continue
                count++
                val accs = (it.getString(iAddr) ?: "").split(';', ',', ' ').mapNotNull { a -> want[key(a.removePrefix("tel:"))] }.distinct()
                if (accs.isEmpty()) continue
                val dir = if (iType >= 0 && it.getInt(iType) == 1) IN else OUT
                val body = clip(it.getString(iBody))
                if (body.isEmpty()) continue // 읽음 표시 · 파일 전송 같은 본문 없는 줄
                for (acc in accs) acc.add(Msg(at, dir, "rcs", body))
            }
            return Source("ok", count, "칸: ${cols.joinToString(",").take(400)}")
        }
    }

    private fun firstColumn(c: Cursor, vararg names: String): Int {
        for (n in names) {
            val i = c.getColumnIndex(n)
            if (i >= 0) return i
        }
        return -1
    }

    // ---- 공통 ----

    private fun query(uri: String, projection: Array<String>, where: Pair<String, String>?): Cursor? =
        cr.query(Uri.parse(uri), projection, where?.first, where?.second?.let { arrayOf(it) }, null)

    private fun clip(s: String?): String {
        val t = (s ?: "").trim()
        return if (t.length > MAX_BODY) t.take(MAX_BODY) + "…" else t
    }
}
