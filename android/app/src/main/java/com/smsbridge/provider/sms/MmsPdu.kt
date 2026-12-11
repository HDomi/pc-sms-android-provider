package com.smsbridge.provider.sms

import java.io.ByteArrayOutputStream

/**
 * 글자만 있는 장문(LMS)을 MMS 로 보내기 위한 PDU 를 직접 만든다.
 * 안드로이드는 PDU 만드는 기능을 공개하지 않아서 OMA MMS 1.2(WSP 인코딩) 규칙대로 쓴다.
 *
 * 구성은 AOSP 문자 앱이 글자만 보낼 때와 같다:
 *   m-send-req 헤더 + multipart/related(start=<smil>) 본문 [smil.xml, text_0.txt(UTF-8)]
 */
object MmsPdu {
    private const val UTF8 = 0x80 or 106 // short-integer 106 = UTF-8

    // 헤더 필드 (값에 0x80 을 더한 형태)
    private const val H_CONTENT_TYPE = 0x84
    private const val H_DELIVERY_REPORT = 0x86
    private const val H_FROM = 0x89
    private const val H_MESSAGE_CLASS = 0x8A
    private const val H_MESSAGE_TYPE = 0x8C
    private const val H_MMS_VERSION = 0x8D
    private const val H_PRIORITY = 0x8F
    private const val H_READ_REPORT = 0x90
    private const val H_RESPONSE_STATUS = 0x92
    private const val H_SUBJECT = 0x96
    private const val H_TO = 0x97
    private const val H_TRANSACTION_ID = 0x98

    // 파트 헤더 · 파라미터
    private const val P_CHARSET = 0x81
    private const val P_NAME = 0x85
    private const val P_CT_MR_TYPE = 0x89
    private const val P_DEP_START = 0x8A
    private const val P_CONTENT_LOCATION = 0x8E
    private const val P_CONTENT_ID = 0xC0

    private const val SMIL =
        "<smil><head><layout><root-layout/>" +
            "<region id=\"Text\" top=\"0\" left=\"0\" height=\"100%\" width=\"100%\"/>" +
            "</layout></head><body><par dur=\"5000ms\"><text src=\"text_0.txt\" region=\"Text\"/></par></body></smil>"

    const val RESPONSE_OK = 0x80

    /** 받는 번호 하나에게 보낼 m-send-req */
    fun sendReq(to: String, text: String, subject: String?, transactionId: String): ByteArray {
        val o = Out()
        o.byte(H_MESSAGE_TYPE); o.byte(0x80) // m-send-req
        o.byte(H_TRANSACTION_ID); o.text(transactionId)
        o.byte(H_MMS_VERSION); o.byte(0x80 or 0x12) // 1.2
        o.byte(H_FROM); o.byte(0x01); o.byte(0x81) // insert-address-token: 통신사가 내 번호를 넣는다
        o.byte(H_TO); o.text("$to/TYPE=PLMN")
        if (!subject.isNullOrBlank()) {
            o.byte(H_SUBJECT); o.encodedString(subject)
        }
        o.byte(H_MESSAGE_CLASS); o.byte(0x80) // personal
        o.byte(H_PRIORITY); o.byte(0x81) // normal
        o.byte(H_DELIVERY_REPORT); o.byte(0x81) // no
        o.byte(H_READ_REPORT); o.byte(0x81) // no

        // Content-Type 은 반드시 마지막 헤더: multipart/related; start="<smil>"; type="application/smil"
        val ct = Out().apply {
            byte(0x80 or 0x33) // application/vnd.wap.multipart.related
            byte(P_DEP_START); text("<smil>")
            byte(P_CT_MR_TYPE); text("application/smil")
        }.bytes()
        o.byte(H_CONTENT_TYPE); o.valueLength(ct.size); o.raw(ct)

        val parts = listOf(
            part(
                contentType = Out().apply { text("application/smil"); byte(P_CHARSET); byte(UTF8); byte(P_NAME); text("smil.xml") }.bytes(),
                contentId = "<smil>",
                location = "smil.xml",
                data = SMIL.toByteArray(Charsets.UTF_8),
            ),
            part(
                contentType = Out().apply { byte(0x80 or 0x03); byte(P_CHARSET); byte(UTF8); byte(P_NAME); text("text_0.txt") }.bytes(),
                contentId = "<text_0>",
                location = "text_0.txt",
                data = text.toByteArray(Charsets.UTF_8),
            ),
        )
        o.uintvar(parts.size)
        for ((headers, data) in parts) {
            o.uintvar(headers.size)
            o.uintvar(data.size)
            o.raw(headers)
            o.raw(data)
        }
        return o.bytes()
    }

    private fun part(contentType: ByteArray, contentId: String, location: String, data: ByteArray): Pair<ByteArray, ByteArray> {
        val h = Out()
        h.valueLength(contentType.size); h.raw(contentType)
        h.byte(P_CONTENT_ID); h.byte(0x22); h.rawText(contentId) // quoted-string
        h.byte(P_CONTENT_LOCATION); h.text(location)
        return h.bytes() to data
    }

    /**
     * 통신사 MMS 서버의 답(m-send-conf)에서 X-Mms-Response-Status 값을 꺼낸다.
     * 0x80 = 접수됨. 못 찾으면 null.
     */
    fun responseStatus(pdu: ByteArray?): Int? {
        if (pdu == null) return null
        var i = 0
        while (i < pdu.size) {
            val h = pdu[i].toInt() and 0xFF
            i++
            if (h < 0x80) return null // 모르는 형식의 헤더. 더 읽지 않는다
            if (i >= pdu.size) return null
            if (h == H_RESPONSE_STATUS) return pdu[i].toInt() and 0xFF
            val b = pdu[i].toInt() and 0xFF
            i += when {
                b >= 0x80 -> 1 // short-integer
                b <= 30 -> 1 + b // short-length + 값
                b == 31 -> {
                    var j = i + 1
                    var len = 0
                    while (j < pdu.size) {
                        val x = pdu[j].toInt() and 0xFF
                        len = (len shl 7) or (x and 0x7F)
                        j++
                        if (x and 0x80 == 0) break
                    }
                    (j - i) + len
                }
                else -> { // text-string: 0x00 까지
                    var j = i
                    while (j < pdu.size && pdu[j].toInt() != 0) j++
                    j - i + 1
                }
            }
        }
        return null
    }

    private class Out {
        private val buf = ByteArrayOutputStream()
        fun byte(b: Int) = buf.write(b)
        fun raw(b: ByteArray) = buf.write(b)
        fun bytes(): ByteArray = buf.toByteArray()

        /** null 로 끝나는 글자. 첫 바이트가 0x80 이상이면 앞에 quote(0x7F) */
        fun text(s: String) {
            val b = s.toByteArray(Charsets.UTF_8)
            if (b.isNotEmpty() && (b[0].toInt() and 0xFF) >= 0x80) byte(0x7F)
            raw(b); byte(0)
        }

        fun rawText(s: String) {
            raw(s.toByteArray(Charsets.UTF_8)); byte(0)
        }

        /** 제목처럼 문자 집합을 밝히는 글자: Value-length Charset Text-string */
        fun encodedString(s: String) {
            val inner = Out().apply { byte(UTF8); text(s) }.bytes()
            valueLength(inner.size); raw(inner)
        }

        fun valueLength(n: Int) {
            if (n <= 30) byte(n) else { byte(31); uintvar(n) }
        }

        fun uintvar(n: Int) {
            var v = n
            val tmp = ArrayList<Int>()
            tmp += v and 0x7F
            v = v ushr 7
            while (v > 0) {
                tmp += (v and 0x7F) or 0x80
                v = v ushr 7
            }
            for (i in tmp.indices.reversed()) byte(tmp[i])
        }
    }
}
