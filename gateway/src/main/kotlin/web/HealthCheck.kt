package web

import java.net.URI
import java.net.http.HttpClient
import java.net.http.WebSocket
import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

/**
 * 容器 HEALTHCHECK 探针。
 *
 * 不是探端口是否开着，而是连本机 `/ws` 走一遍真实的鉴权握手（口令正确时服务端会回
 * `{"t":"ready"}`）——只有业务链路真的活着才算健康。这样之前那种「进程没崩、healthz 还在
 * 200、但会话收发全部卡死」的假死状态，会被 Docker 判为 unhealthy 从而自动重启。
 *
 * 退出码：0 = 健康；1 = 不健康。
 */
fun main() {
    val port = System.getenv("PORT")?.takeIf { it.isNotBlank() } ?: "8080"
    val token = System.getenv("ACCESS_TOKEN")?.takeIf { it.isNotBlank() }
    val ready = CompletableFuture<Boolean>()
    try {
        val client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build()
        val listener = object : WebSocket.Listener {
            override fun onOpen(ws: WebSocket) {
                ws.request(1)
                if (token != null) {
                    ws.sendText("""{"t":"auth","token":${jsonString(token)}}""", true)
                } else {
                    // 没设口令：能建立 WS 连接即视为健康
                    ready.complete(true)
                }
            }

            override fun onText(ws: WebSocket, data: CharSequence, last: Boolean): CompletionStage<*>? {
                if (data.contains("\"ready\"")) ready.complete(true)
                ws.request(1)
                return null
            }

            override fun onError(ws: WebSocket, error: Throwable) {
                ready.completeExceptionally(error)
            }

            override fun onClose(ws: WebSocket, statusCode: Int, reason: String): CompletionStage<*>? {
                // 握手没走完就关了（比如口令错被服务端 VIOLATED_POLICY 断开）→ 不健康
                ready.complete(false)
                return null
            }
        }
        client.newWebSocketBuilder()
            .connectTimeout(Duration.ofSeconds(5))
            .buildAsync(URI.create("ws://127.0.0.1:$port/ws"), listener)
            .get(6, TimeUnit.SECONDS)
        val ok = ready.get(6, TimeUnit.SECONDS)
        exitProcess(if (ok) 0 else 1)
    } catch (e: Throwable) {
        System.err.println("health check failed: ${e.message}")
        exitProcess(1)
    }
}

/** 只用于把口令安全地塞进 JSON 字符串字段。 */
private fun jsonString(value: String): String = buildString {
    append('"')
    for (ch in value) {
        when (ch) {
            '"' -> append("\\\"")
            '\\' -> append("\\\\")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> append(ch)
        }
    }
    append('"')
}
