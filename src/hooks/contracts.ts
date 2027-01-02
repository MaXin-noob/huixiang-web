import type { GatewayHandlers } from "../gateway";

export type AccountHandlers = Required<Pick<GatewayHandlers, 'onAccount' | 'onRemember' | 'onBookmarks' | 'onContacts' | 'onCloud' | 'onCloudChat' | 'onCloudMessage' | 'onCloudSend'> >;
export type ChatHandlers = Required<Pick<GatewayHandlers, 'onChat' | 'onHistory' | 'onPoke'> >;
export type VoiceHandlers = Required<Pick<GatewayHandlers, 'onVoice'> >;
export type StreamHandlers = Required<Pick<GatewayHandlers, 'onStream' | 'onWebLive'> >;

/** One current bridge per App instance; Gateway never owns UI state. */
export interface AppHandlers {
  account: AccountHandlers;
  chat: ChatHandlers;
  voice: VoiceHandlers;
  stream: StreamHandlers;
}
