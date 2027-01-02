import { useMemo, useState, type CSSProperties } from "react";
import { Avatar as SemiAvatar } from "@douyinfe/semi-ui";
import { avatarColor, avatarSources, initial } from "../ui";

/** 头像：优先真实图片（账号 / 服务器 / myTeamSpeak），失败逐级回退到首字母色块。底层用 Semi Avatar。 */
export function Avatar({
  id,
  name,
  avatar,
  myTeamSpeakAvatar,
  ownId,
  avatarToken,
  accountAvatar,
  size,
  live = false,
}: {
  id: number;
  name: string;
  avatar?: string;
  myTeamSpeakAvatar?: string;
  ownId: number;
  avatarToken: string;
  accountAvatar: string;
  size: number;
  /** 该用户正在直播：显示 Semi 的粉色动效边框与「直播」角标。 */
  live?: boolean;
}) {
  const sources = useMemo(
    () => avatarSources({ id, avatar, myTeamSpeakAvatar }, ownId, accountAvatar, avatarToken),
    [id, avatar, myTeamSpeakAvatar, ownId, accountAvatar, avatarToken],
  );
  const [idx, setIdx] = useState(0);
  const src = sources[idx];
  const liveProps = live ? LIVE_AVATAR_PROPS : {};
  // Semi 的 topSlot/border 样式按 size 档位（24/32/40/48…）取值；像素尺寸用 style 覆盖，
  // 但档位必须落在合法枚举里，否则角标没有宽高会缩成一个点。
  const sizeTier = size <= 24 ? 'extra-small' : 'default';
  if (src) {
    return (
      <SemiAvatar
        alt={name}
        src={src}
        size={sizeTier}
        className="sh-avatar-semi"
        style={{ width: size, height: size, flex: '0 0 auto' }}
        onError={() => setIdx((i) => i + 1)}
        {...liveProps}
      />
    );
  }
  // 注意：Semi 在存在 border/topSlot/bottomSlot 时会把 style 同时铺到外层 wrapper 和
  // 定位 div 上；若把 background 放进 style，就会在圆形头像后面多出一块方形色块。
  // 因此背景与字号改用 CSS 变量交给内层 .sh-avatar-fb 处理。
  const fallbackStyle = {
    width: size,
    height: size,
    flex: '0 0 auto',
    '--sh-avatar-bg': avatarColor(id),
    '--sh-avatar-fs': `${Math.round(size * 0.42)}px`,
  } as CSSProperties;
  return (
    <SemiAvatar
      alt={name}
      size={sizeTier}
      className="sh-avatar-semi sh-avatar-fb"
      style={fallbackStyle}
      {...liveProps}
    >
      {initial(name)}
    </SemiAvatar>
  );
}

/** 直播头像装饰：粉色流光边框 + 顶部「直播」渐变角标（Semi Avatar 2.52+ 能力）。 */
const LIVE_AVATAR_PROPS = {
  border: { color: '#FE2C55', motion: true },
  contentMotion: true,
  topSlot: {
    text: '直播',
    gradientStart: 'rgb(255,23,100)',
    gradientEnd: 'rgb(237,52,148)',
  },
} as const;
