package com.smsbridge.provider.sms

import android.content.ContentResolver
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.provider.ContactsContract
import android.util.Log

/**
 * 받은 문자를 모은다 (protocol/PROTOCOL.md 7절). 정리(AI) · 숨김은 PC 가 하고, 여기서는 읽기만 한다.
 * 범위: unread = 안 읽은 문자, read = 읽은 문자, all = 모두.
 *
 * "읽지 않음"은 폰 문자 앱이 저장소에 남긴 read = 0 이다. 문자 앱에서 그 대화를 열면 1 이 된다.
 * 이 앱은 기본 문자 앱이 아니라서 read 값을 바꿀 수 없다 (PC 의 "처리 완료"는 PC 목록에서만 숨긴다).
 */
class SmsInbox(context: Context) {

    data class Msg(val id: String, val number: String, val at: Long, val kind: String, val body: String, val read: Boolean, val name: String? = null)

    /** contacts: 연락처 이름 찾기 결과 ok | no_permission | error */
    class Result(val sources: Map<String, SmsHistory.Source>, val items: List<Msg>, val read: String, val contacts: String)

    companion object {
        private const val TAG = "SmsInbox"
        private const val MAX_BODY = 1000
        private const val MMS_ADDR_FROM = 137
        const val UNREAD = "unread"
        const val READ = "read"
        const val ALL = "all"

        /** 모르는 값은 안 읽은 문자로 */
        fun scope(s: String?): String = if (s == READ || s == ALL) s else UNREAD
    }

    private val cr: ContentResolver = context.contentResolver

    /** sinceMs 이후(0 이면 전체) 받은 문자 중 scope(unread · read · all)에 맞는 것. 최신순으로 limit 개까지 */
    fun query(sinceMs: Long, limit: Int, scope: String = UNREAD): Result {
        val max = limit.coerceIn(1, 500)
        val sc = scope(scope)
        val out = ArrayList<Msg>()
        val sources = linkedMapOf(
            "sms" to guarded("sms") { readSms(out, sinceMs, max, sc) },
            "mms" to guarded("mms") { readMms(out, sinceMs, max, sc) },
            "rcs" to guarded("rcs") { readRcs(out, sinceMs, max, sc) },
        )
        out.sortByDescending { it.at }
        val items = if (out.size > max) out.subList(0, max) else out
        val (names, contacts) = contactNames(items.map { it.number }.distinct())
        return Result(sources, items.map { m -> names[m.number]?.let { m.copy(name = it) } ?: m }, sc, contacts)
    }

    /** 번호 → 폰에 저장된 이름. 연락처 권한이 없으면 이름 없이 */
    private fun contactNames(numbers: List<String>): Pair<Map<String, String>, String> {
        val out = HashMap<String, String>()
        return try {
            for (n in numbers) {
                val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(n))
                cr.query(uri, arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0)?.takeIf { s -> s.isNotBlank() }?.let { name -> out[n] = name.trim() }
                }
            }
            out to "ok"
        } catch (e: SecurityException) {
            out to "no_permission"
        } catch (e: Exception) {
            Log.w(TAG, "contact lookup failed", e)
            out to "error"
        }
    }

    /** SQL 조건: read 칸 */
    private fun readClause(scope: String): String = when (scope) {
        READ -> " AND read != 0"
        ALL -> ""
        else -> " AND read = 0"
    }

    private fun wanted(scope: String, read: Boolean): Boolean = when (scope) {
        READ -> read
        ALL -> true
        else -> !read
    }

    private fun guarded(name: String, block: () -> SmsHistory.Source): SmsHistory.Source = try {
        block()
    } catch (e: SecurityException) {
        SmsHistory.Source("no_permission", 0, e.message?.take(200))
    } catch (e: IllegalArgumentException) {
        SmsHistory.Source("unavailable", 0, e.message?.take(200))
    } catch (e: Exception) {
        Log.w(TAG, "$name read failed", e)
        SmsHistory.Source("error", 0, "${e.javaClass.simpleName}: ${e.message}".take(200))
    }

    // ---- 일반 문자: type 1 = 받은 문자 ----

    private fun readSms(out: MutableList<Msg>, sinceMs: Long, max: Int, scope: String): SmsHistory.Source {
        val where = StringBuilder("type = 1").append(readClause(scope))
        val args = ArrayList<String>()
        if (sinceMs > 0) {
            where.append(" AND date >= ?")
            args += sinceMs.toString()
        }
        val c = cr.query(Uri.parse("content://sms"), arrayOf("_id", "address", "body", "date", "read"), where.toString(), args.toTypedArray(), "date DESC")
            ?: return SmsHistory.Source("unavailable", 0)
        var count = 0
        c.use {
            val iId = it.getColumnIndexOrThrow("_id")
            val iAddr = it.getColumnIndexOrThrow("address")
            val iBody = it.getColumnIndexOrThrow("body")
            val iDate = it.getColumnIndexOrThrow("date")
            val iRead = it.getColumnIndexOrThrow("read")
            while (it.moveToNext() && count < max) {
                val number = SmsHistory.key(it.getString(iAddr)) ?: continue
                count++
                out += Msg("sms:${it.getLong(iId)}", number, it.getLong(iDate), "sms", clip(it.getString(iBody)), it.getInt(iRead) != 0)
            }
        }
        return SmsHistory.Source("ok", count)
    }

    // ---- 장문(LMS) · 사진 문자: msg_box 1 = 받은 문자. 보낸 사람은 addr type 137 ----

    private fun readMms(out: MutableList<Msg>, sinceMs: Long, max: Int, scope: String): SmsHistory.Source {
        val where = StringBuilder("msg_box = 1").append(readClause(scope))
        val args = ArrayList<String>()
        if (sinceMs > 0) {
            where.append(" AND date >= ?")
            args += (sinceMs / 1000).toString()
        }
        val c = cr.query(Uri.parse("content://mms"), arrayOf("_id", "date", "read"), where.toString(), args.toTypedArray(), "date DESC")
            ?: return SmsHistory.Source("unavailable", 0)
        val rows = ArrayList<Triple<Long, Long, Boolean>>() // id, at(ms), 읽음
        c.use {
            val iId = it.getColumnIndexOrThrow("_id")
            val iDate = it.getColumnIndexOrThrow("date")
            val iRead = it.getColumnIndexOrThrow("read")
            while (it.moveToNext() && rows.size < max) rows += Triple(it.getLong(iId), it.getLong(iDate) * 1000, it.getInt(iRead) != 0)
        }
        val texts = mmsTexts(rows.map { it.first })
        var count = 0
        for ((id, at, read) in rows) {
            val number = sender(id) ?: continue
            count++
            val body = texts[id]?.takeIf { it.isNotBlank() } ?: "(사진 · 첨부 문자)"
            out += Msg("mms:$id", number, at, "mms", clip(body), read)
        }
        return SmsHistory.Source("ok", count)
    }

    private fun sender(id: Long): String? {
        val c = cr.query(Uri.parse("content://mms/$id/addr"), arrayOf("address", "type"), "type = $MMS_ADDR_FROM", null, null) ?: return null
        c.use {
            val iAddr = it.getColumnIndexOrThrow("address")
            while (it.moveToNext()) SmsHistory.key(it.getString(iAddr))?.let { k -> return k }
        }
        return null
    }

    private fun mmsTexts(ids: List<Long>): Map<Long, String> {
        val out = HashMap<Long, StringBuilder>()
        for (chunk in ids.distinct().chunked(400)) {
            if (chunk.isEmpty()) continue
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

    // ---- 채팅+ (삼성 RCS). 칸 이름이 폰마다 달라 이름으로 찾는다. 읽음 칸이 없으면 '모든 문자'일 때만 읽는다 ----

    private fun readRcs(out: MutableList<Msg>, sinceMs: Long, max: Int, scope: String): SmsHistory.Source {
        val c = cr.query(Uri.parse("content://im/chat"), null, null, null, null)
            ?: return SmsHistory.Source("unavailable", 0, "content://im/chat 없음 (삼성 채팅+ 저장소가 없는 폰)")
        var count = 0
        c.use {
            val cols = it.columnNames.toList()
            val iId = firstColumn(it, "_id")
            val iAddr = firstColumn(it, "address", "recipients", "remote_uri")
            val iBody = firstColumn(it, "body", "text", "content")
            val iDate = firstColumn(it, "date", "timestamp", "date_sent")
            val iType = firstColumn(it, "type", "message_type", "direction")
            val iRead = firstColumn(it, "read", "seen", "is_read")
            if (iId < 0 || iAddr < 0 || iBody < 0 || iDate < 0 || iType < 0 || (iRead < 0 && scope != ALL)) {
                return SmsHistory.Source("error", 0, "읽음 · 방향 칸을 못 찾음 · 칸: ${cols.joinToString(",").take(400)}")
            }
            while (it.moveToNext() && count < max) {
                if (it.getInt(iType) != 1) continue
                val read = iRead >= 0 && it.getInt(iRead) != 0
                if (!wanted(scope, read)) continue
                var at = it.getLong(iDate)
                if (at in 1 until 100_000_000_000L) at *= 1000
                if (sinceMs > 0 && at < sinceMs) continue
                val number = (it.getString(iAddr) ?: "").split(';', ',', ' ')
                    .firstNotNullOfOrNull { a -> SmsHistory.key(a.removePrefix("tel:")) } ?: continue
                val body = clip(it.getString(iBody))
                if (body.isEmpty()) continue
                count++
                out += Msg("rcs:${it.getLong(iId)}", number, at, "rcs", body, read)
            }
            return SmsHistory.Source("ok", count, "칸: ${cols.joinToString(",").take(400)}")
        }
    }

    private fun firstColumn(c: Cursor, vararg names: String): Int {
        for (n in names) {
            val i = c.getColumnIndex(n)
            if (i >= 0) return i
        }
        return -1
    }

    private fun clip(s: String?): String {
        val t = (s ?: "").trim()
        return if (t.length > MAX_BODY) t.take(MAX_BODY) + "…" else t
    }
}
