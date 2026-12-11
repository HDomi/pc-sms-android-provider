package com.smsbridge.provider.data

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.smsbridge.provider.conn.Protocol
import org.json.JSONArray
import org.json.JSONObject

data class JobRow(val id: String, val state: String, val intervalMs: Long, val subId: Int?, val createdAt: Long)

data class ItemRow(
    val jobId: String,
    val itemId: String,
    val seq: Int,
    val number: String,
    val text: String,
    val status: String,
    val error: String?,
    val parts: Int?,
    /** "sms" | "mms" (장문 LMS) */
    val kind: String = Protocol.KIND_SMS,
    val subject: String? = null,
)

/**
 * 작업 · 번호별 상태를 폰에 저장한다. 앱이 죽거나 USB 가 빠져도 여기서 이어 간다.
 * 번호별 상태의 기준은 이 DB 다 (PROTOCOL.md 4절).
 */
class JobStore(context: Context) : SQLiteOpenHelper(context, "jobs.db", null, 2) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """CREATE TABLE jobs (
                id TEXT PRIMARY KEY,
                state TEXT NOT NULL,
                interval_ms INTEGER NOT NULL,
                sub_id INTEGER,
                created_at INTEGER NOT NULL
            )""",
        )
        db.execSQL(
            """CREATE TABLE items (
                job_id TEXT NOT NULL,
                item_id TEXT NOT NULL,
                seq INTEGER NOT NULL,
                number TEXT NOT NULL,
                text TEXT NOT NULL,
                status TEXT NOT NULL,
                error TEXT,
                parts INTEGER,
                kind TEXT NOT NULL DEFAULT 'sms',
                subject TEXT,
                PRIMARY KEY (job_id, item_id)
            )""",
        )
        db.execSQL("CREATE INDEX items_job_seq ON items(job_id, seq)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            // 2: 장문(LMS) 발송. 예전 건은 모두 일반 문자
            db.execSQL("ALTER TABLE items ADD COLUMN kind TEXT NOT NULL DEFAULT 'sms'")
            db.execSQL("ALTER TABLE items ADD COLUMN subject TEXT")
        }
    }

    fun insertJob(job: JobRow, items: List<Protocol.StartItem>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.insertOrThrow("jobs", null, ContentValues().apply {
                put("id", job.id)
                put("state", job.state)
                put("interval_ms", job.intervalMs)
                if (job.subId != null) put("sub_id", job.subId) else putNull("sub_id")
                put("created_at", job.createdAt)
            })
            items.forEachIndexed { i, it ->
                db.insertOrThrow("items", null, ContentValues().apply {
                    put("job_id", job.id)
                    put("item_id", it.id)
                    put("seq", i)
                    put("number", it.number)
                    put("text", it.text)
                    put("status", Protocol.QUEUED)
                    put("kind", it.kind)
                    if (it.subject != null) put("subject", it.subject) else putNull("subject")
                })
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        prune()
    }

    /** 끝나지 않은(running / paused) 가장 최근 작업 */
    fun activeJob(): JobRow? = readableDatabase.rawQuery(
        "SELECT id, state, interval_ms, sub_id, created_at FROM jobs WHERE state IN (?, ?) ORDER BY created_at DESC LIMIT 1",
        arrayOf(Protocol.RUNNING, Protocol.PAUSED),
    ).use { c ->
        if (!c.moveToFirst()) null
        else JobRow(c.getString(0), c.getString(1), c.getLong(2), if (c.isNull(3)) null else c.getInt(3), c.getLong(4))
    }

    fun job(id: String): JobRow? = readableDatabase.rawQuery(
        "SELECT id, state, interval_ms, sub_id, created_at FROM jobs WHERE id = ?",
        arrayOf(id),
    ).use { c ->
        if (!c.moveToFirst()) null
        else JobRow(c.getString(0), c.getString(1), c.getLong(2), if (c.isNull(3)) null else c.getInt(3), c.getLong(4))
    }

    fun items(jobId: String): List<ItemRow> = readableDatabase.rawQuery(
        "SELECT job_id, item_id, seq, number, text, status, error, parts, kind, subject FROM items WHERE job_id = ? ORDER BY seq",
        arrayOf(jobId),
    ).use { c ->
        val out = ArrayList<ItemRow>(c.count)
        while (c.moveToNext()) {
            out += row(c)
        }
        out
    }

    /** 다음에 보낼 건 (queued 중 가장 앞) */
    fun nextQueued(jobId: String): ItemRow? = readableDatabase.rawQuery(
        "SELECT job_id, item_id, seq, number, text, status, error, parts, kind, subject FROM items WHERE job_id = ? AND status = ? ORDER BY seq LIMIT 1",
        arrayOf(jobId, Protocol.QUEUED),
    ).use { c ->
        if (!c.moveToFirst()) null
        else row(c)
    }

    private fun row(c: android.database.Cursor) = ItemRow(
        c.getString(0), c.getString(1), c.getInt(2), c.getString(3), c.getString(4),
        c.getString(5), if (c.isNull(6)) null else c.getString(6), if (c.isNull(7)) null else c.getInt(7),
        c.getString(8) ?: Protocol.KIND_SMS, if (c.isNull(9)) null else c.getString(9),
    )

    fun updateItem(jobId: String, itemId: String, status: String, error: String?, parts: Int?) {
        writableDatabase.update("items", ContentValues().apply {
            put("status", status)
            if (error != null) put("error", error) else putNull("error")
            if (parts != null) put("parts", parts)
        }, "job_id = ? AND item_id = ?", arrayOf(jobId, itemId))
    }

    fun updateJobState(jobId: String, state: String) {
        writableDatabase.update("jobs", ContentValues().apply { put("state", state) }, "id = ?", arrayOf(jobId))
    }

    /** 남은 건(queued)을 모두 취소로 바꾸고 바뀐 item id 목록을 돌려준다. */
    fun cancelQueued(jobId: String): List<String> {
        val ids = items(jobId).filter { it.status == Protocol.QUEUED }.map { it.itemId }
        writableDatabase.update(
            "items", ContentValues().apply { put("status", Protocol.CANCELLED) },
            "job_id = ? AND status = ?", arrayOf(jobId, Protocol.QUEUED),
        )
        return ids
    }

    /**
     * 앱이 전송 도중 죽었으면 'sending' 으로 남은 건이 있다. 실제로 나갔는지 알 수 없으므로
     * 두 번 보내지 않도록 실패(interrupted)로 처리한다. 사용자는 PC 에서 "다시 보내기"를 할 수 있다.
     */
    fun failStuckSending(jobId: String): List<String> {
        val ids = items(jobId).filter { it.status == Protocol.SENDING }.map { it.itemId }
        writableDatabase.update(
            "items", ContentValues().apply {
                put("status", Protocol.FAILED)
                put("error", "interrupted")
            },
            "job_id = ? AND status = ?", arrayOf(jobId, Protocol.SENDING),
        )
        return ids
    }

    data class Counts(val total: Int, val sent: Int, val failed: Int)

    fun counts(jobId: String): Counts = readableDatabase.rawQuery(
        "SELECT COUNT(*), SUM(status = ?), SUM(status = ?) FROM items WHERE job_id = ?",
        arrayOf(Protocol.SENT, Protocol.FAILED, jobId),
    ).use { c ->
        c.moveToFirst()
        Counts(c.getInt(0), c.getInt(1), c.getInt(2))
    }

    /** hello 에 실어 보낼 작업 상태 (PROTOCOL.md hello.job) */
    fun snapshot(job: JobRow): JSONObject = JSONObject()
        .put("jobId", job.id)
        .put("state", job.state)
        .put("intervalMs", job.intervalMs)
        .put("items", JSONArray().apply {
            items(job.id).forEach {
                put(JSONObject().put("id", it.itemId).put("number", it.number).put("status", it.status).put("kind", it.kind).apply {
                    if (it.error != null) put("error", it.error)
                })
            }
        })

    /** 오래된 작업은 최근 20개만 남긴다. */
    private fun prune() {
        val db = writableDatabase
        db.execSQL(
            "DELETE FROM items WHERE job_id NOT IN (SELECT id FROM jobs ORDER BY created_at DESC LIMIT 20)",
        )
        db.execSQL("DELETE FROM jobs WHERE id NOT IN (SELECT id FROM jobs ORDER BY created_at DESC LIMIT 20)")
    }
}
