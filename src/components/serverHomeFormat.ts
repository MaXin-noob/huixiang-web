

export function fmtTime(seconds: number): string {
  // 服务器给的多半是秒；兼容毫秒。
  const ms = seconds > 1e11 ? seconds : seconds * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function fmtUptime(sec: number): string {
  const day = Math.floor(sec / 86400);
  const hour = Math.floor((sec % 86400) / 3600);
  const min = Math.floor((sec % 3600) / 60);
  if (day > 0) return `${day} 天 ${hour} 小时`;
  if (hour > 0) return `${hour} 小时 ${min} 分`;
  return `${min} 分钟`;
}

/** 频道简介常夹着 BBCode、[img]ts3image://…[/img] 和默认频道的英文尾巴；标题栏只留真正的文字。 */
export function cleanChannelDescription(text: string): string {
  return text
    // 图片、链接连同包在里面的内容一起去掉
    .replace(/\[img\][\s\S]*?\[\/img\]/gi, ' ')
    .replace(/\[url=[^\]]*\][\s\S]*?\[\/url\]/gi, ' ')
    // 其余 BBCode 标签：[b]…[/b]、[color=…]…[/color]、[size=…] 之类
    .replace(/\[\/?[a-z0-9*]+(?:=[^\]]*)?\]/gi, ' ')
    // 没被标签包住的纯图片/网址残留
    .replace(/\b(?:ts3image|ts3server|https?):\/\/\S+/gi, ' ')
    // 服务端给默认频道自动加的英文说明尾巴
    .replace(/this is the default channel\.?/gi, ' ')
    // 折叠多余空白
    .replace(/\s+/g, ' ')
    .trim();
}
