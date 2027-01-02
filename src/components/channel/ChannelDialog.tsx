import { Button, Checkbox, Input, InputNumber, Modal, Select, Slider, TextArea } from "@douyinfe/semi-ui";
import { type ChannelKind, type ChannelNode, type State } from "../../protocol";
import ChannelIcon from "./ChannelIcon";
import { type ChanForm } from "./channelForm";

interface Props {
  setChanDialog: React.Dispatch<React.SetStateAction<{ mode: "create" | "edit"; target: ChannelNode | null; } | null>>;
  chanDialog: { mode: "create" | "edit"; target: ChannelNode | null; };
  chanForm: ChanForm;
  setChanForm: React.Dispatch<React.SetStateAction<ChanForm>>;
  state: State;
  chanIconBusy: boolean;
  chanIconInput: React.MutableRefObject<HTMLInputElement | null>;
  pickChanIcon: (file: File) => Promise<void>;
  flat: Array<{ channel: ChannelNode; depth: number; }>;
  submitChannel: () => void;
}

export default function ChannelDialog({
  setChanDialog,
  chanDialog,
  chanForm,
  setChanForm,
  state,
  chanIconBusy,
  chanIconInput,
  pickChanIcon,
  flat,
  submitChannel,
}: Props) {
  return (
    <Modal
          visible
          onCancel={() => setChanDialog(null)}
          footer={null}
          header={null}
          closable={false}
          modalContentClass="sh-modal sh-modal-form"
          width={440}
          centered
        >
            <div className="sh-modal-title">
              {chanDialog.mode === 'create'
                ? '新建频道'
                : `编辑「${chanDialog.target?.display || chanDialog.target?.name || ''}」`}
            </div>
            <div className="sh-modal-desc">
              {chanDialog.mode === 'create'
                ? '填好频道信息后创建；没有权限时服务器会拒绝并在右下角提示。'
                : '只提交改动过的字段，清空描述即可删除描述。'}
            </div>

            <div className="sh-form">
              <label className="sh-form-row">
                <span className="sh-form-label">名称</span>
                <Input
                  className="sh-form-input"
                  value={chanForm.name}
                  maxLength={60}
                  autoFocus
                  onChange={(value) => setChanForm((f) => ({ ...f, name: value }))}
                  placeholder="频道名称"
                />
              </label>

              {(chanDialog.mode === 'edit' || chanDialog.mode === 'create') && (
                <div className="sh-form-row">
                  <span className="sh-form-label">头像</span>
                  <div className="sh-form-inline sh-chan-icon-edit">
                    <span className="sh-chan-icon-preview">
                      <ChannelIcon iconId={chanForm.iconId} token={state.avatarToken ?? ''} />
                    </span>
                    <Button size="small" loading={chanIconBusy} onClick={() => chanIconInput.current?.click()}>
                      选择图片
                    </Button>
                    {chanForm.iconId > 0 && (
                      <Button size="small" type="tertiary" onClick={() => setChanForm((f) => ({ ...f, iconId: 0 }))}>
                        移除
                      </Button>
                    )}
                    <input
                      ref={chanIconInput}
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => {
                        const picked = e.target.files?.[0];
                        e.target.value = '';
                        if (picked) void pickChanIcon(picked);
                      }}
                    />
                  </div>
                </div>
              )}

              <label className="sh-form-row">
                <span className="sh-form-label">描述</span>
                <TextArea
                  className="sh-form-input sh-form-textarea"
                  value={chanForm.description}
                  maxLength={300}
                  rows={2}
                  borderless
                  onChange={(value) => setChanForm((f) => ({ ...f, description: value }))}
                  placeholder="可选，显示在频道头部"
                />
              </label>

              {chanDialog.mode === 'create' && (
                <label className="sh-form-row">
                  <span className="sh-form-label">父频道</span>
                  <Select
                    className="sh-form-select"
                    value={chanForm.parent}
                    onChange={(value) => setChanForm((f) => ({ ...f, parent: Number(value) }))}
                  >
                    <Select.Option value={0}>（根目录）</Select.Option>
                    {flat
                      .filter((r) => !r.channel.spacer)
                      .map(({ channel, depth }) => (
                        <Select.Option key={channel.id} value={channel.id}>
                          {'　'.repeat(depth) + (channel.display || channel.name)}
                        </Select.Option>
                      ))}
                  </Select>
                </label>
              )}

              <div className="sh-form-row">
                <span className="sh-form-label">类型</span>
                <Select
                  className="sh-form-select"
                  value={chanForm.kind}
                  onChange={(value) => setChanForm((f) => ({ ...f, kind: value as ChannelKind }))}
                >
                  <Select.Option value="permanent">永久</Select.Option>
                  <Select.Option value="semi">半永久</Select.Option>
                  <Select.Option value="temporary">临时</Select.Option>
                </Select>
              </div>

              <div className="sh-form-row">
                <span className="sh-form-label">编解码</span>
                <Select
                  className="sh-form-select"
                  value={chanForm.codec}
                  onChange={(value) => setChanForm((f) => ({ ...f, codec: Number(value) }))}
                >
                  <Select.Option value={4}>Opus Voice</Select.Option>
                  <Select.Option value={5}>Opus Music</Select.Option>
                </Select>
              </div>

              <div className="sh-form-row">
                <span className="sh-form-label">音质</span>
                <div className="sh-form-inline">
                  <Slider
                    className="sh-form-range"
                    min={0}
                    max={10}
                    step={1}
                    value={chanForm.quality}
                    aria-label="音质"
                    onChange={(value) => setChanForm((f) => ({ ...f, quality: Number(value) }))}
                  />
                  <span className="sh-form-val">{chanForm.quality}</span>
                </div>
              </div>

              <div className="sh-form-row">
                <span className="sh-form-label">最大人数</span>
                <div className="sh-form-inline">
                  <InputNumber
                    className="sh-form-input"
                    min={-1}
                    value={chanForm.maxClients}
                    hideButtons
                    aria-label="最大人数"
                    onChange={(value) => setChanForm((f) => ({ ...f, maxClients: Number(value) }))}
                  />
                  <span className="sh-form-hint">-1 表示不限</span>
                </div>
              </div>

              <div className="sh-form-row">
                <span className="sh-form-label">密码</span>
                <Checkbox
                  className="sh-form-check"
                  checked={chanForm.password}
                  onChange={(e) => setChanForm((f) => ({ ...f, password: !!e.target.checked }))}
                >
                  设置频道密码
                </Checkbox>
              </div>

              {chanForm.password && (
                <label className="sh-form-row">
                  <span className="sh-form-label">{chanDialog.mode === 'edit' ? '新密码' : '密码'}</span>
                  <Input
                    className="sh-form-input"
                    mode="password"
                    value={chanForm.newPassword}
                    onChange={(value) => setChanForm((f) => ({ ...f, newPassword: value }))}
                    placeholder={chanDialog.mode === 'edit' ? '留空则不修改原密码' : '频道密码'}
                  />
                </label>
              )}
            </div>

            <div className="sh-modal-actions">
              <Button className="sh-btn-ghost btn-semi" htmlType="button" onClick={() => setChanDialog(null)}>
                取消
              </Button>
              <Button className="sh-btn-primary btn-semi" htmlType="button" onClick={submitChannel}>
                {chanDialog.mode === 'create' ? '创建' : '保存'}
              </Button>
            </div>
        </Modal>
  );
}
