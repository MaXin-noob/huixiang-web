import { parseAddress } from './serverAddress';

const raw = (import.meta.env.VITE_DIRECT_SERVER as string | undefined)?.trim() ?? '';

/** 构建期 VITE_DIRECT_SERVER 的原始值；空串表示未设置。 */
export const DIRECT_SERVER_RAW = raw;

/** 构建期直连服务器地址；未设置或格式非法时为 null。 */
export const DIRECT_SERVER = raw ? parseAddress(raw) : null;

/** 已设置 VITE_DIRECT_SERVER 但地址无法识别。 */
export const DIRECT_SERVER_INVALID = raw.length > 0 && DIRECT_SERVER === null;
