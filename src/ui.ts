// 头像配色和首字母：一份 uid 永远拿到同一个颜色，别每帧换脸。

import { gatewayUrl } from './gatewayOrigin';
import { eachMember, type ChannelNode, type ChatLine, type Member } from './protocol';

const AVATAR_COLORS = [
  '#6c4bf6',
  '#3f6fe0',
  '#de8a2b',
  '#14b89a',
  '#0e9e86',
  '#7a5af8',
  '#2f8fbf',
  '#b25e00',
];

export function avatarColor(key: string | number): string {
  const s = String(key ?? '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) % 9973;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}

export function initial(name: string): string {
  const t = (name ?? '').trim();
  return t ? t.slice(0, 1).toUpperCase() : '?';
}

/**
 * 一个人的头像地址，按顺序尝试：自己的账号头像 > 服务器头像 > 对方公开的 myTeamSpeak 头像。
 * 服务器头像要经过网关，地址里带这个标签页的头像令牌；令牌为空（还没连上）就跳过。
 */
export function avatarSources(
  person: { id: number; avatar?: string; myTeamSpeakAvatar?: string },
  ownId: number,
  accountAvatar: string,
  avatarToken: string,
): string[] {
  const out: string[] = [];
  if (ownId > 0 && person.id === ownId && accountAvatar) out.push(accountAvatar);
  if (person.avatar && avatarToken) {
    out.push(gatewayUrl(`/avatar/${avatarToken}/${person.id}?v=${encodeURIComponent(person.avatar)}`));
  }
  if (person.myTeamSpeakAvatar) out.push(person.myTeamSpeakAvatar);
  return out;
}

/**
 * 历史消息里保存的是发送当时的 clientId，重连后会变；用稳定的 TS UID 找当前成员，
 * 把显示用的 id 换成当前 clientId，并补上缺失的头像元数据。找不到当前成员就原样保留，
 * 不按旧 clientId 猜人，避免给离线成员错配头像。
 */
export function resolveChatLines(lines: ChatLine[], tree: ChannelNode[], ownId: number): ChatLine[] {
  if (lines.length === 0 || tree.length === 0) return lines;
  const byUid = new Map<string, Member>();
  let ownUid = '';
  eachMember(tree, (m) => {
    if (m.uid) byUid.set(m.uid, m);
    if (m.id === ownId) ownUid = m.uid;
  });
  let changed = false;
  const out = lines.map((line) => {
    const uid = line.fromUid;
    if (!uid) return line;
    const member = byUid.get(uid);
    if (!member) {
      if (!ownUid || uid !== ownUid) return line;
      changed = true;
      return { ...line, from: ownId, mine: true };
    }
    const next: ChatLine = {
      ...line,
      from: member.id,
      avatar: line.avatar || member.avatar,
      avatarName: line.avatarName || member.avatarName,
      myTeamSpeakAvatar: line.myTeamSpeakAvatar || member.myTeamSpeakAvatar,
    };
    if (member.id === ownId) next.mine = true;
    if (
      next.from === line.from &&
      next.avatar === line.avatar &&
      next.avatarName === line.avatarName &&
      next.myTeamSpeakAvatar === line.myTeamSpeakAvatar &&
      next.mine === line.mine
    ) {
      return line;
    }
    changed = true;
    return next;
  });
  return changed ? out : lines;
}
