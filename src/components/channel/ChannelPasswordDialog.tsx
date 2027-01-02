import { Button, Input, Modal } from "@douyinfe/semi-ui";
import { type ChannelNode } from "../../protocol";

interface Props {
  setPwChannel: React.Dispatch<React.SetStateAction<ChannelNode | null>>;
  pwChannel: ChannelNode;
  pwValue: string;
  setPwValue: React.Dispatch<React.SetStateAction<string>>;
  submitPassword: () => void;
}

export default function ChannelPasswordDialog({
  setPwChannel,
  pwChannel,
  pwValue,
  setPwValue,
  submitPassword,
}: Props) {
  return (
    <Modal
          visible
          onCancel={() => setPwChannel(null)}
          footer={null}
          header={null}
          closable={false}
          modalContentClass="sh-modal"
          width={360}
          centered
        >
            <div className="sh-modal-title">加入「{pwChannel.display || pwChannel.name}」</div>
            <div className="sh-modal-desc">这个频道有密码，请输入后加入。</div>
            <Input
              className="sh-modal-input"
              mode="password"
              value={pwValue}
              onChange={(value) => setPwValue(value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitPassword();
              }}
              placeholder="频道密码"
              autoFocus
            />
            <div className="sh-modal-actions">
              <Button className="sh-btn-ghost btn-semi" htmlType="button" onClick={() => setPwChannel(null)}>
                取消
              </Button>
              <Button className="sh-btn-primary btn-semi" htmlType="button" onClick={submitPassword}>
                加入
              </Button>
            </div>
        </Modal>
  );
}
