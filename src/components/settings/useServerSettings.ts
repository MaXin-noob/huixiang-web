import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { confirmDanger, showError } from "../../feedback";
import { gatewayUrl } from "../../gatewayOrigin";
import type { ServerInfo } from "../../protocol";

const SERVER_BANNER_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

const SERVER_BANNER_MAX_BYTES = 5 * 1024 * 1024;

/** 服务器设置接口的错误文案：兼容网关返回纯文本或 JSON `{ error }`。 */
async function readServerSettingResponse(res: Response, fallback: string): Promise<void> {
  const raw = await res.text().catch(() => '');
  let payload: { ok?: unknown; error?: unknown; message?: unknown } | null = null;
  try {
    payload = raw ? (JSON.parse(raw) as { ok?: unknown; error?: unknown; message?: unknown }) : null;
  } catch {
    // 网关也可能直接返回一段纯文本错误。
  }
  const message =
    typeof payload?.error === 'string'
      ? payload.error.trim()
      : typeof payload?.message === 'string'
        ? payload.message.trim()
        : '';
  if (!res.ok || payload?.ok === false) {
    throw new Error(message || raw.trim() || `${fallback}（${res.status}）`);
  }
}

interface Deps {
  banner: string | null;
  info: ServerInfo | null;
  setMoreOpen: React.Dispatch<React.SetStateAction<boolean>>;
  fileToken: string;
}

export function useServerSettings({
  banner,
  info,
  setMoreOpen,
  fileToken,
}: Deps) {

  const [serverSettingsOpen, setServerSettingsOpen] = useState(false);

  const [bannerFile, setBannerFile] = useState<File | null>(null);

  const [bannerPreviewUrl, setBannerPreviewUrl] = useState<string | null>(null);

  const [bannerBusy, setBannerBusy] = useState(false);

  const [serverPasswordDraft, setServerPasswordDraft] = useState('');

  const [serverPasswordBusy, setServerPasswordBusy] = useState(false);

  const bannerFileRef = useRef<HTMLInputElement | null>(null);


  useEffect(() => {
    return () => {
      if (bannerPreviewUrl) URL.revokeObjectURL(bannerPreviewUrl);
    };
  }, [bannerPreviewUrl]);

  const bannerPreview = bannerPreviewUrl ?? banner;

  const passwordStatus: "已设置" | "未设置" | null =
    typeof info?.passwordRequired === 'boolean' ? (info.passwordRequired ? '已设置' : '未设置') : null;


  const resetServerBanner = () => {
    setBannerFile(null);
    setBannerPreviewUrl(null);
  };

  const openServerSettings = () => {
    setMoreOpen(false);
    resetServerBanner();
    setServerPasswordDraft('');
    setServerSettingsOpen(true);
  };

  const closeServerSettings = () => {
    if (bannerBusy || serverPasswordBusy) return;
    setServerSettingsOpen(false);
    resetServerBanner();
    setServerPasswordDraft('');
  };

  const pickServerBanner = () => bannerFileRef.current?.click();

  const onServerBannerFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!SERVER_BANNER_TYPES.includes(file.type)) {
      showError('封面仅支持 PNG、JPEG、WebP 或 GIF 图片');
      return;
    }
    if (file.size > SERVER_BANNER_MAX_BYTES) {
      showError('封面图片不能超过 5MB');
      return;
    }
    setBannerFile(file);
    setBannerPreviewUrl(URL.createObjectURL(file));
  };

  const saveServerBanner = async () => {
    if (bannerBusy) return;
    if (!bannerFile) {
      showError('请先选择封面图片');
      return;
    }
    if (!fileToken) {
      showError('网关会话尚未就绪，请稍候再试');
      return;
    }
    setBannerBusy(true);
    try {
      const res = await fetch(gatewayUrl('/server/banner'), {
        method: 'POST',
        headers: {
          'Content-Type': bannerFile.type,
          'X-File-Token': fileToken,
        },
        credentials: 'include',
        body: bannerFile,
      });
      await readServerSettingResponse(res, '保存封面失败');
      Toast.success('服务器封面已更新');
      setServerSettingsOpen(false);
      resetServerBanner();
    } catch (e) {
      showError(e, '保存封面失败，请稍后重试');
    } finally {
      setBannerBusy(false);
    }
  };

  const submitServerPassword = async (password: string, successText: string) => {
    if (serverPasswordBusy) return;
    if (!fileToken) {
      showError('网关会话尚未就绪，请稍候再试');
      return;
    }
    setServerPasswordBusy(true);
    try {
      const res = await fetch(gatewayUrl('/server/password'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-File-Token': fileToken,
        },
        credentials: 'include',
        body: JSON.stringify({ password }),
      });
      await readServerSettingResponse(res, '修改服务器密码失败');
      Toast.success(successText);
      setServerPasswordDraft('');
    } catch (e) {
      showError(e, '修改服务器密码失败，请稍后重试');
    } finally {
      setServerPasswordBusy(false);
    }
  };

  const applyServerPassword = () => {
    if (!serverPasswordDraft) {
      showError('请输入新密码');
      return;
    }
    void submitServerPassword(serverPasswordDraft, '服务器密码已设置');
  };

  const clearServerPassword = () => {
    confirmDanger({
      title: '清除服务器密码',
      content: '清除后，新连接无需密码即可进入服务器。确定清除吗？',
      okText: '清除',
      onOk: () => submitServerPassword('', '服务器密码已清除'),
    });
  };
  return {
    serverSettingsOpen,
    closeServerSettings,
    bannerBusy,
    serverPasswordBusy,
    bannerPreview,
    bannerFileRef,
    onServerBannerFile,
    pickServerBanner,
    bannerFile,
    saveServerBanner,
    passwordStatus,
    serverPasswordDraft,
    setServerPasswordDraft,
    applyServerPassword,
    clearServerPassword,
    openServerSettings,
  };
}
