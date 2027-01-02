import { Button, Input, Modal } from "@douyinfe/semi-ui";

interface Props {
  shareOpen: boolean;
  setShareOpen: React.Dispatch<React.SetStateAction<boolean>>;
  copyShare: () => Promise<void>;
  shareUrl: string;
}

export default function ShareDialog({
  shareOpen,
  setShareOpen,
  copyShare,
  shareUrl,
}: Props) {
  return (
    <Modal
          title="分享连接"
          visible={shareOpen}
          onCancel={() => setShareOpen(false)}
          width={520}
          footer={
            <div className="sh-share-foot">
              <Button className="btn-semi" htmlType="button" onClick={() => setShareOpen(false)}>
                关闭
              </Button>
              <Button className="btn-semi" htmlType="button" theme="solid" type="primary" onClick={() => void copyShare()}>
                复制连接
              </Button>
            </div>
          }
        >
          <div className="sh-share-body">
            <p className="sh-share-tip">
              把这条连接发给别人，对方打开后会自动以「匿名用户」身份进入本服务器；地址、服务器密码和网关口令都已加密，不会明文显示。
            </p>
            <Input className="sh-share-input" value={shareUrl} readOnly onFocus={(e) => e.currentTarget.select()} />
          </div>
        </Modal>
  );
}
