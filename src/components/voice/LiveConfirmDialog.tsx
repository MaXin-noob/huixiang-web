import { Modal, Radio, RadioGroup } from "@douyinfe/semi-ui";
import { LIVE_CLARITY_OPTIONS, type LiveClarity } from "../../stream";

interface Props {
  liveConfirmOpen: boolean;
  setLiveConfirmOpen: React.Dispatch<React.SetStateAction<boolean>>;
  liveClarity: LiveClarity;
  onShareLive: ((clarity: LiveClarity) => void) | undefined;
  setLiveClarity: React.Dispatch<React.SetStateAction<LiveClarity>>;
}

export default function LiveConfirmDialog({
  liveConfirmOpen,
  setLiveConfirmOpen,
  liveClarity,
  onShareLive,
  setLiveClarity,
}: Props) {
  return (
    <Modal
          title="开启网页直播"
          visible={liveConfirmOpen}
          onCancel={() => setLiveConfirmOpen(false)}
          onOk={() => {
            const clarity = liveClarity;
            setLiveConfirmOpen(false);
            onShareLive?.(clarity);
          }}
          okText="开始直播"
          cancelText="取消"
        >
          <div className="sh-set-hint" style={{ marginBottom: 12 }}>
            该功能仅限浏览器用户观看，原生 TeamSpeak 客户端无法观看。
            2K 档位需要主播端上行带宽约 8–12 Mbps。
          </div>
          <div style={{ marginBottom: 8, fontWeight: 500 }}>清晰度</div>
          <RadioGroup value={liveClarity} onChange={(e) => setLiveClarity(e.target.value as LiveClarity)}>
            {LIVE_CLARITY_OPTIONS.map((opt) => (
              <Radio key={opt.value} value={opt.value}>
                {opt.label}
              </Radio>
            ))}
          </RadioGroup>
        </Modal>
  );
}
