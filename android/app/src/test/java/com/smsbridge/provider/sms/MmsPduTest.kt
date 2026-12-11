package com.smsbridge.provider.sms

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class MmsPduTest {

    private fun u(vararg b: Int) = ByteArray(b.size) { b[it].toByte() }

    @Test
    fun sendReqHeaders() {
        val pdu = MmsPdu.sendReq("01012345678", "안녕하세요 장문 시험", "제목", "T1")
        // m-send-req, transaction-id "T1", version 1.2
        assertArrayEquals(u(0x8C, 0x80, 0x98, 'T'.code, '1'.code, 0, 0x8D, 0x92, 0x89, 0x01, 0x81, 0x97), pdu.copyOfRange(0, 12))
        val s = String(pdu, Charsets.ISO_8859_1)
        assertTrue(s.contains("01012345678/TYPE=PLMN\u0000"))
        // 본문 글자는 UTF-8 그대로 들어간다
        val body = "안녕하세요 장문 시험".toByteArray(Charsets.UTF_8)
        assertTrue(String(pdu, Charsets.ISO_8859_1).endsWith(String(body, Charsets.ISO_8859_1)))
        // 독립 디코더(파이썬)로 한 번 더 확인할 수 있게 남긴다
        File("build/mms-sample.pdu").writeBytes(pdu)
    }

    @Test
    fun longTextUsesUintvarLengths() {
        val text = "가".repeat(1000) // 3000바이트 → 2바이트 uintvar
        val pdu = MmsPdu.sendReq("01012345678", text, null, "T2")
        assertTrue(pdu.size > 3000)
        File("build/mms-long.pdu").writeBytes(pdu)
    }

    @Test
    fun responseStatus() {
        // m-send-conf: type, tid "T1", version, response-status 0x80, message-id "abc"
        val ok = u(0x8C, 0x81, 0x98, 'T'.code, '1'.code, 0, 0x8D, 0x92, 0x92, 0x80, 0x8B, 'a'.code, 'b'.code, 'c'.code, 0)
        assertEquals(0x80, MmsPdu.responseStatus(ok))
        // 응답 문구(encoded-string, value-length 형태)가 상태보다 앞에 와도 건너뛴다
        val denied = u(0x8C, 0x81, 0x98, 'T'.code, 0, 0x8D, 0x92, 0x93, 0x03, 0xEA, 'x'.code, 0, 0x92, 0xE1)
        assertEquals(0xE1, MmsPdu.responseStatus(denied))
        assertNull(MmsPdu.responseStatus(null))
        assertNull(MmsPdu.responseStatus(u(0x8C, 0x81)))
    }
}
