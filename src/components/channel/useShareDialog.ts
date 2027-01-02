import { useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { showError } from "../../feedback";

interface Deps {
  onShareLink: (() => Promise<string>) | undefined;
}

export function useShareDialog({
  onShareLink,
}: Deps) {

  const [shareOpen, setShareOpen] = useState(false);

  const [shareUrl, setShareUrl] = useState('');


  const openShare = async () => {
    if (!onShareLink) return;
    try {
      const url = await onShareLink();
      if (!url) {
        showError('当前没有可分享的服务器信息');
        return;
      }
      setShareUrl(url);
      setShareOpen(true);
    } catch {
      showError('生成分享连接失败');
    }
  };


  const copyShare = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      Toast.success('分享连接已复制');
    } catch {
      showError('复制失败');
    }
  };
  return {
    openShare,
    shareOpen,
    setShareOpen,
    copyShare,
    shareUrl,
  };
}
