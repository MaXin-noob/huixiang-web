import { Button, Modal, Select, TextArea } from "@douyinfe/semi-ui";
import { type Member } from "../../protocol";

interface Props {
  setModTarget: React.Dispatch<React.SetStateAction<{ member: Member; kind: "channel" | "server" | "ban"; } | null>>;
  modTarget: { member: Member; kind: "channel" | "server" | "ban"; };
  modReason: string;
  setModReason: React.Dispatch<React.SetStateAction<string>>;
  banSeconds: number;
  setBanSeconds: React.Dispatch<React.SetStateAction<number>>;
  submitMod: () => void;
}

export default function MemberModerationDialog({
  setModTarget,
  modTarget,
  modReason,
  setModReason,
  banSeconds,
  setBanSeconds,
  submitMod,
}: Props) {
  return (
    <Modal
          visible
          onCancel={() => setModTarget(null)}
          footer={null}
          header={null}
          closable={false}
          modalContentClass="sh-modal"
          width={400}
          centered
        >
          <div className="sh-modal-title">
            {modTarget.kind === 'channel'
              ? `把「${modTarget.member.nickname}」踢出频道`
              : modTarget.kind === 'server'
                ? `把「${modTarget.member.nickname}」踢出服务器`
                : `封禁「${modTarget.member.nickname}」`}
          </div>
          <div className="sh-modal-desc">
            {modTarget.kind === 'channel'
              ? '该成员会回到默认频道，仍留在服务器上。'
              : modTarget.kind === 'server'
                ? '该成员会被断开连接，但之后还能重新加入。'
                : '封禁后该成员将无法再进入，直到封禁到期；时长选「永久」则一直有效。'}
          </div>
          <div className="sh-form">
            <label className="sh-form-row">
              <span className="sh-form-label">原因</span>
              <TextArea
                className="sh-form-input sh-form-textarea"
                value={modReason}
                maxLength={200}
                rows={3}
                borderless
                onChange={(value) => setModReason(value)}
                placeholder="可选，会告知对方"
              />
            </label>
            {modTarget.kind === 'ban' && (
              <div className="sh-form-row">
                <span className="sh-form-label">时长</span>
                <Select
                  className="sh-form-select"
                  value={banSeconds}
                  onChange={(value) => setBanSeconds(Number(value))}
                >
                  <Select.Option value={60}>1 分钟</Select.Option>
                  <Select.Option value={600}>10 分钟</Select.Option>
                  <Select.Option value={3600}>1 小时</Select.Option>
                  <Select.Option value={86400}>1 天</Select.Option>
                  <Select.Option value={0}>永久</Select.Option>
                </Select>
              </div>
            )}
          </div>
          <div className="sh-modal-actions">
            <Button className="sh-btn-ghost btn-semi" htmlType="button" onClick={() => setModTarget(null)}>
              取消
            </Button>
            <Button
              className={`${modTarget.kind === 'ban' || modTarget.kind === 'server' ? 'sh-btn-danger' : 'sh-btn-primary'} btn-semi`}
              htmlType="button"
              onClick={submitMod}
            >
              确定
            </Button>
          </div>
        </Modal>
  );
}
