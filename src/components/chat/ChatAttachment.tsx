import { useTransferSignal } from '../files/useTransferSignal';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@douyinfe/semi-ui';
import { showError } from '../../feedback';
import { IconClose, IconDownload, IconFile } from '@douyinfe/semi-icons';
import { downloadFile, formatBytes, saveBlob } from '../../files';
import { getImageBlobCached, imageCacheKey } from '../../imageCache';
import type { ChatAttachmentInfo } from '../../chatAttach';

interface Props {
  att: ChatAttachmentInfo;
  /** 会话文件令牌，取字节要用；没连上时为空串。 */
  token: string;
}

/** 聊天里的一条附件：图片给缩略预览，其它文件给文件卡片，都能下载。 */
export default function ChatAttachment({ att, token }: Props) {
  const transferSignal = useTransferSignal(token, att.cid);
  const isImage = att.kind === 'image';
  const [url, setUrl] = useState<string | null>(null);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [viewerOpen, setViewerOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    if (!isImage || !token) {
      setPhase('ready');
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setPhase('loading');
    setError('');
    setViewerOpen(false);
    setZoomed(false);
    const key = imageCacheKey(att.cid, att.path, att.size);
    getImageBlobCached(key, () =>
      downloadFile({ signal: transferSignal.current, token, cid: att.cid, path: att.path, expectedSize: att.size }),
    )
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
        setPhase('ready');
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
        setPhase('error');
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [att.cid, att.path, att.size, isImage, token, transferSignal]);

  // 大图预览打开时：Esc 关闭、锁住页面滚动。
  useEffect(() => {
    if (!viewerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setViewerOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [viewerOpen]);

  const closeViewer = () => {
    setViewerOpen(false);
    setZoomed(false);
  };

  const download = async () => {
    if (!token) {
      showError('还没连上服务器，暂时无法下载');
      return;
    }
    try {
      const blob = await downloadFile({ signal: transferSignal.current, token, cid: att.cid, path: att.path, expectedSize: att.size });
      saveBlob(blob, att.name);
    } catch (e: unknown) {
      showError(e instanceof Error ? e.message : String(e));
    }
  };

  const dlButton = (
    <Button
      className="sh-attach-dl btn-semi"
      htmlType="button"
      size="small"
      icon={<IconDownload />}
      onClick={() => void download()}
    >
      下载
    </Button>
  );

  if (isImage) {
    return (
      <div className="sh-attach-img">
        {phase === 'loading' && <div className="sh-attach-ph">图片加载中…</div>}
        {phase === 'error' && <div className="sh-attach-ph sh-attach-err">图片加载失败：{error}</div>}
        {url && (
          <img
            className="sh-attach-img-el"
            src={url}
            alt={att.name}
            role="button"
            tabIndex={0}
            title={att.size > 0 ? `${att.name} · ${formatBytes(att.size)}（点击放大查看）` : `${att.name}（点击放大查看）`}
            onClick={() => setViewerOpen(true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setViewerOpen(true);
              }
            }}
          />
        )}
        <div className="sh-attach-foot">
          <span className="sh-attach-name" title={att.name}>
            {att.name}
          </span>
          <span className="sh-attach-size">{att.size > 0 ? formatBytes(att.size) : ''}</span>
          {dlButton}
        </div>
        {viewerOpen &&
          url &&
          createPortal(
            <div
              className="sh-img-viewer"
              role="dialog"
              aria-modal="true"
              aria-label={`查看图片：${att.name}`}
              onClick={closeViewer}
            >
              <div className="sh-img-viewer-bar" onClick={(e) => e.stopPropagation()}>
                <span className="sh-img-viewer-name" title={att.name}>
                  {att.name}
                </span>
                {att.size > 0 && <span className="sh-img-viewer-size">{formatBytes(att.size)}</span>}
                <span className="sh-img-viewer-tip">
                  点击图片{zoomed ? '还原' : '查看原图'} · 点击空白处或按 Esc 关闭
                </span>
                <button
                  type="button"
                  className="sh-img-viewer-btn"
                  onClick={() => void download()}
                >
                  <IconDownload size="small" />
                  下载
                </button>
                <button
                  type="button"
                  className="sh-img-viewer-close"
                  aria-label="关闭预览"
                  onClick={closeViewer}
                >
                  <IconClose />
                </button>
              </div>
              <div className={`sh-img-viewer-stage${zoomed ? ' is-zoomed' : ''}`}>
                <img
                  className="sh-img-viewer-img"
                  src={url}
                  alt={att.name}
                  title={zoomed ? '点击还原为适应窗口' : '点击查看原图大小'}
                  onClick={(e) => {
                    e.stopPropagation();
                    setZoomed((z) => !z);
                  }}
                />
              </div>
            </div>,
            document.body,
          )}
      </div>
    );
  }

  return (
    <div className="sh-attach-file">
      <span className="sh-attach-ico">
        <IconFile size="large" />
      </span>
      <span className="sh-attach-info">
        <span className="sh-attach-name" title={att.name}>
          {att.name}
        </span>
        <span className="sh-attach-size">{formatBytes(att.size)}</span>
      </span>
      {dlButton}
    </div>
  );
}
