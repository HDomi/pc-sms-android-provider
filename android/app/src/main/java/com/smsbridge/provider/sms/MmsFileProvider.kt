package com.smsbridge.provider.sms

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File

/**
 * 보낼 MMS PDU 파일을 시스템(전화 · MMS 서비스)에 넘겨주는 통로.
 * 다른 앱에는 열리지 않고(exported=false), SmsManager.sendMultimediaMessage 가 읽기 권한만 잠깐 받아 읽는다.
 */
class MmsFileProvider : ContentProvider() {

    companion object {
        const val AUTHORITY = "com.smsbridge.provider.mms"
        private val NAME = Regex("^[A-Za-z0-9_-]{1,64}\\.pdu$")

        fun dir(context: Context): File = File(context.cacheDir, "mms").apply { mkdirs() }
        fun uri(name: String): Uri = Uri.parse("content://$AUTHORITY/$name")
    }

    override fun onCreate(): Boolean = true

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        val name = uri.lastPathSegment ?: throw IllegalArgumentException("no name")
        require(NAME.matches(name)) { "bad name" }
        val f = File(dir(context!!), name)
        if (!f.exists()) throw java.io.FileNotFoundException(name)
        return ParcelFileDescriptor.open(f, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun getType(uri: Uri): String = "application/vnd.wap.mms-message"
    override fun query(uri: Uri, p: Array<out String>?, s: String?, a: Array<out String>?, o: String?): Cursor? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, s: String?, a: Array<out String>?): Int = 0
    override fun update(uri: Uri, v: ContentValues?, s: String?, a: Array<out String>?): Int = 0
}
