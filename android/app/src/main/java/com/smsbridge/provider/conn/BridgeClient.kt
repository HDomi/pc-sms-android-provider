package com.smsbridge.provider.conn

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit

/**
 * PC 로 붙는 WebSocket 클라이언트. ws://127.0.0.1:<port> (adb reverse 터널).
 * 끊기면 1 → 2 → 4 → … 최대 10초 간격으로 다시 붙는다.
 * 콜백은 모두 서비스의 단일 스레드 scope 에서 불린다.
 */
class BridgeClient(
    private val scope: CoroutineScope,
    private val onOpen: () -> Unit,
    private val onMessage: (String) -> Unit,
    private val onDisconnected: () -> Unit,
) {
    private val http = OkHttpClient.Builder()
        .pingInterval(10, TimeUnit.SECONDS) // 퐁이 안 오면 OkHttp 가 연결 실패로 처리
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()

    private var ws: WebSocket? = null
    private var port = 0
    private var generation = 0
    private var stopped = true
    private var reconnectJob: Job? = null
    private var backoffMs = 1000L

    var connected = false
        private set

    fun connect(port: Int) {
        this.port = port
        stopped = false
        backoffMs = 1000L
        reconnectJob?.cancel()
        open()
    }

    fun send(text: String): Boolean = connected && (ws?.send(text) ?: false)

    fun stop() {
        stopped = true
        reconnectJob?.cancel()
        generation++
        ws?.close(1000, "bye")
        ws = null
        if (connected) {
            connected = false
            onDisconnected()
        }
    }

    private fun open() {
        val gen = ++generation
        ws?.cancel()
        val req = Request.Builder().url("ws://127.0.0.1:$port").build()
        ws = http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                scope.launch {
                    if (gen != generation) return@launch
                    connected = true
                    backoffMs = 1000L
                    onOpen()
                }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                scope.launch { if (gen == generation) onMessage(text) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                scope.launch { if (gen == generation) lost() }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                scope.launch { if (gen == generation) lost() }
            }
        })
    }

    private fun lost() {
        generation++ // 이 소켓의 남은 콜백은 무시
        ws = null
        if (connected) {
            connected = false
            onDisconnected()
        }
        if (stopped) return
        reconnectJob?.cancel()
        reconnectJob = scope.launch {
            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(10_000L)
            if (!stopped) open()
        }
    }
}
