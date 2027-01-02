import { Button, Modal } from "@douyinfe/semi-ui";
import { type ChannelNode } from "../../protocol";

interface Props {
  setDeleteTarget: React.Dispatch<React.SetStateAction<ChannelNode | null>>;
  deleteTarget: ChannelNode;
  confirmDeleteChannel: () => void;
}

export default function ChannelDeleteDialog({
  setDeleteTarget,
  deleteTarget,
  confirmDeleteChannel,
}: Props) {
  return (
    <Modal
          visible
          onCancel={() => setDeleteTarget(null)}
          footer={null}
          header={null}
          closable={false}
          modalContentClass="sh-modal"
          width={360}
          centered
        >
            <div className="sh-modal-title">删除「{deleteTarget.display || deleteTarget.name}」</div>
            <div className="sh-modal-desc">
              会连同其子频道一起删除，频道里的人会被移到默认频道。此操作不可撤销。
            </div>
            <div className="sh-modal-actions">
              <Button className="sh-btn-ghost btn-semi" htmlType="button" onClick={() => setDeleteTarget(null)}>
                取消
              </Button>
              <Button className="sh-btn-danger btn-semi" htmlType="button" onClick={confirmDeleteChannel}>
                删除
              </Button>
            </div>
        </Modal>
  );
}
