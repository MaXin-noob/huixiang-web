import { type ChannelKind, type ChannelNode } from "../../protocol";

/** 频道表单的本地状态。 */
export type ChanForm = {
  name: string;
  description: string;
  parent: number;
  kind: ChannelKind;
  password: boolean;
  newPassword: string;
  codec: number;
  quality: number;
  maxClients: number;
  iconId: number;
};

export function defaultChanForm(): ChanForm {
  return {
    name: '',
    description: '',
    parent: 0,
    kind: 'permanent',
    password: false,
    newPassword: '',
    codec: 4,
    quality: 6,
    maxClients: -1,
    iconId: 0,
  };
}

/** 本地 findChannel，避免每个渲染都深搜两次。 */
export function findChannelSafe(tree: ChannelNode[], id: number): ChannelNode | null {
  for (const c of tree) {
    if (c.id === id) return c;
    const deep = findChannelSafe(c.children, id);
    if (deep) return deep;
  }
  return null;
}
