package web

import java.io.ByteArrayOutputStream
import java.security.SecureRandom
import java.util.Base64
import java.util.TreeMap
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * 火山引擎 RTC（veRTC）的接入参数，全部来自环境变量。
 *
 * 只有 [appId] 和 [appKey] 两个：client 用 appId 建引擎，appKey 只在服务端用来签 Token，
 * 浏览器永远拿不到 appKey。正式 Token 必须由服务端生成，控制台的临时 Token 只用于调试。
 */
object VolcRtcConfig {
    private fun env(name: String): String = System.getenv(name)?.trim().orEmpty()

    val appId: String = env("VOLC_RTC_APP_ID")
    val appKey: String = env("VOLC_RTC_APP_KEY")

    val enabled: Boolean get() = appId.isNotEmpty() && appKey.isNotEmpty()
}

/**
 * 火山引擎 RTC 的服务端 Token 生成（AccessToken，版本 001）。
 *
 * 格式与官方 Java 参考实现（RTC_Token.zip/java）一致：
 *   token = "001" + appId(24) + Base64( msg || signature )
 *   msg   = nonce(int32 LE) issuedAt(int32 LE) expireAt(int32 LE)
 *           roomId(uint16 len + utf8) userId(uint16 len + utf8)
 *           privileges(uint16 count + [int16 key LE + int32 expire LE] * n)
 *   signature = HMAC-SHA256(appKey, msg)
 *
 * 权限位：PrivPublishStream=0（连带写入 1/2/3 音视频/数据发布），PrivSubscribeStream=4。
 * 至少要有发布或订阅其中之一才能进房；权限自身的过期时间传 0 即可，最终受 Token 级 expireAt 约束。
 */
object VolcRtc {
    private const val PRIV_PUBLISH_STREAM = 0
    private const val PRIV_PUBLISH_AUDIO = 1
    private const val PRIV_PUBLISH_VIDEO = 2
    private const val PRIV_PUBLISH_DATA = 3
    private const val PRIV_SUBSCRIBE_STREAM = 4

    private const val VERSION = "001"

    /**
     * 生成一个只能进 [roomId]、身份为 [userId] 的 Token。
     * [canPublish] 为 true 是主播（可发流），false 是观众（只订阅）。
     */
    fun generate(
        roomId: String,
        userId: String,
        expireSeconds: Int = 6 * 3600,
        canPublish: Boolean,
        canSubscribe: Boolean = true,
    ): String {
        check(VolcRtcConfig.enabled) { "火山引擎 RTC 未配置 VOLC_RTC_APP_ID / VOLC_RTC_APP_KEY" }
        val now = (System.currentTimeMillis() / 1000).toInt()
        val expireAt = now + expireSeconds
        val nonce = SecureRandom().nextInt()

        val privileges = TreeMap<Short, Int>()
        val t = 0 // 权限自身不过期，交给 Token 级 expireAt
        if (canPublish) {
            privileges[PRIV_PUBLISH_STREAM.toShort()] = t
            privileges[PRIV_PUBLISH_VIDEO.toShort()] = t
            privileges[PRIV_PUBLISH_AUDIO.toShort()] = t
            privileges[PRIV_PUBLISH_DATA.toShort()] = t
        }
        if (canSubscribe) privileges[PRIV_SUBSCRIBE_STREAM.toShort()] = t

        val body = ByteBuf()
            .putInt(nonce)
            .putInt(now)
            .putInt(expireAt)
            .putString(roomId)
            .putString(userId)
            .putIntMap(privileges)
            .asBytes()
        val signature = hmac(VolcRtcConfig.appKey, body)
        // 官方实现里 content = put(msg) + put(signature)，而 ByteBuf.put(byte[]) 会写入
        // uint16 长度前缀；即 Base64 前的内容是 [len(msg)][msg][len(sig)][sig]，两段都带长度前缀。
        val content = ByteBuf().putBytes(body).putBytes(signature).asBytes()
        return VERSION + VolcRtcConfig.appId + Base64.getEncoder().encodeToString(content)
    }

    private fun hmac(key: String, msg: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        return mac.doFinal(msg)
    }

    /** 小端字节缓冲，只实现 Token 打包需要的几个 put。 */
    private class ByteBuf {
        private val out = ByteArrayOutputStream()

        fun putInt(v: Int): ByteBuf {
            out.write(v and 0xFF)
            out.write((v ushr 8) and 0xFF)
            out.write((v ushr 16) and 0xFF)
            out.write((v ushr 24) and 0xFF)
            return this
        }

        fun putShort(v: Int): ByteBuf {
            out.write(v and 0xFF)
            out.write((v ushr 8) and 0xFF)
            return this
        }

        fun putString(s: String): ByteBuf = putBytes(s.toByteArray(Charsets.UTF_8))

        fun putBytes(bytes: ByteArray): ByteBuf {
            putShort(bytes.size)
            out.write(bytes)
            return this
        }

        fun putIntMap(m: TreeMap<Short, Int>): ByteBuf {
            putShort(m.size)
            for ((k, v) in m) {
                putShort(k.toInt())
                putInt(v)
            }
            return this
        }

        fun asBytes(): ByteArray = out.toByteArray()
    }
}

/**
 * 直播厂商的选择：只有一个厂商能在同一部署里生效。
 *
 * 通过 LIVE_PROVIDER=livekit|volcengine 显式指定；不填时若只有一家配了密钥就自动选它。
 * [validate] 在启动时调用，保证「用 LiveKit 就不能用火山，反之亦然」——两套密钥同时出现直接拒绝启动。
 */
object LiveProvider {
    private fun env(name: String): String = System.getenv(name)?.trim()?.lowercase().orEmpty()

    private val explicit: String = env("LIVE_PROVIDER")

    /** 已配置密钥的厂商（可能 0、1 或 2 个）。 */
    val configured: List<String> = buildList {
        if (LiveKitConfig.enabled) add("livekit")
        if (VolcRtcConfig.enabled) add("volcengine")
    }

    /** 当前生效的厂商名；空串表示没有可用厂商。 */
    val name: String = when {
        explicit.isNotEmpty() -> explicit
        configured.size == 1 -> configured.first()
        else -> ""
    }

    val enabled: Boolean get() = name == "livekit" || name == "volcengine"

    fun validate() {
        if (explicit.isNotEmpty() && explicit !in listOf("livekit", "volcengine")) {
            error("LIVE_PROVIDER 只能是 livekit 或 volcengine，当前为「$explicit」")
        }
        if (configured.size > 1) {
            error(
                "LIVE_PROVIDER 是互斥的：检测到同时配置了 ${configured.joinToString("、")} 的密钥，" +
                    "请只保留一个厂商的环境变量（LiveKit 用 LIVEKIT_*，火山用 VOLC_RTC_*）",
            )
        }
        if (explicit.isNotEmpty() && configured.isNotEmpty() && explicit != configured.first()) {
            error("LIVE_PROVIDER=$explicit，但检测到实际配置的是 ${configured.first()} 的密钥，两者不一致")
        }
        if (explicit.isNotEmpty() && configured.isEmpty()) {
            error("LIVE_PROVIDER=$explicit，但对应的厂商环境变量没有配全（密钥为空）")
        }
    }
}
