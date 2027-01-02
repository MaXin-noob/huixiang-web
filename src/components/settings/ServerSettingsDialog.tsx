import { type ChangeEvent } from "react";
import { Button, Input, Modal } from "@douyinfe/semi-ui";
import { formatBytes } from "../../files";

interface Props {
  serverSettingsOpen: boolean;
  closeServerSettings: () => void;
  bannerBusy: boolean;
  serverPasswordBusy: boolean;
  bannerPreview: string | null;
  bannerFileRef: React.MutableRefObject<HTMLInputElement | null>;
  onServerBannerFile: (e: ChangeEvent<HTMLInputElement>) => void;
  pickServerBanner: () => void | undefined;
  bannerFile: File | null;
  saveServerBanner: () => Promise<void>;
  passwordStatus: "已设置" | "未设置" | null;
  serverPasswordDraft: string;
  setServerPasswordDraft: React.Dispatch<React.SetStateAction<string>>;
  applyServerPassword: () => void;
  clearServerPassword: () => void;
}

export default function ServerSettingsDialog({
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
}: Props) {
  return (
    <Modal
          title="服务器设置"
          visible={serverSettingsOpen}
          onCancel={closeServerSettings}
          width={520}
          footer={
            <div className="sh-share-foot">
              <Button
                className="btn-semi"
                htmlType="button"
                disabled={bannerBusy || serverPasswordBusy}
                onClick={closeServerSettings}
              >
                关闭
              </Button>
            </div>
          }
        >
          <div className="sh-server-set">
            <div className="sh-server-set-section">
              <div className="sh-set-label">服务器封面</div>
              <div className="sh-set-desc">
                支持 PNG、JPEG、WebP 或 GIF 图片，最大 5MB；保存后会显示在左侧服务器信息区。
              </div>
              <div className="sh-server-set-banner">
                {bannerPreview ? (
                  <img src={bannerPreview} alt="服务器封面预览" />
                ) : (
                  <div className="sh-server-set-banner-empty">暂无封面</div>
                )}
              </div>
              <input
                ref={bannerFileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                onChange={onServerBannerFile}
              />
              <div className="sh-server-set-actions">
                <Button size="small" disabled={bannerBusy} onClick={pickServerBanner}>
                  {bannerFile ? '重新选择' : '选择图片'}
                </Button>
                <Button
                  theme="solid"
                  type="primary"
                  size="small"
                  loading={bannerBusy}
                  disabled={!bannerFile || bannerBusy}
                  onClick={() => void saveServerBanner()}
                >
                  {bannerBusy ? '上传中…' : '保存封面'}
                </Button>
              </div>
              {bannerFile && (
                <div className="sh-set-hint">
                  已选择：{bannerFile.name}（{formatBytes(bannerFile.size)}）
                </div>
              )}
            </div>

            <div className="sh-server-set-section">
              <div className="sh-set-label">服务器密码</div>
              <div className="sh-set-desc">
                设置后，新连接需要输入密码才能进入服务器。
                {passwordStatus && <span className="sh-server-set-status">当前状态：{passwordStatus}</span>}
              </div>
              <div className="sh-nick-row">
                <Input
                  mode="password"
                  value={serverPasswordDraft}
                  onChange={(v) => setServerPasswordDraft(v)}
                  placeholder="输入新密码"
                  showClear
                  aria-label="服务器新密码"
                  onEnterPress={applyServerPassword}
                />
                <Button
                  theme="solid"
                  type="primary"
                  loading={serverPasswordBusy}
                  disabled={!serverPasswordDraft || serverPasswordBusy}
                  onClick={applyServerPassword}
                >
                  设置密码
                </Button>
              </div>
              <div className="sh-server-set-actions">
                <Button type="danger" size="small" disabled={serverPasswordBusy} onClick={clearServerPassword}>
                  清除密码
                </Button>
              </div>
              <div className="sh-set-hint">不会显示或回显当前服务器密码。</div>
            </div>
          </div>
        </Modal>
  );
}
