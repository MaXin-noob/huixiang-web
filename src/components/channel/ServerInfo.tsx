import { Button, Input, Popover, Tag, Typography } from "@douyinfe/semi-ui";
import { IconMore, IconClose, IconPulse, IconShare } from "@douyinfe/semi-icons";
import LatencyChart from "../voice/LatencyChart";
import type { PingPoint, PingSample } from "../../pingStats";
import { type State } from "../../protocol";
import { initial } from "../../ui";
import { IcSearch } from "../serverHomeIcons";

interface Props {
  state: State;
  openShare: () => Promise<void>;
  setMoreOpen: React.Dispatch<React.SetStateAction<boolean>>;
  searchOpen: boolean;
  query: string;
  setQuery: React.Dispatch<React.SetStateAction<string>>;
  setSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
  recovering: boolean | undefined;
  online: number;
  maxClients: number | null;
  toneTag: Record<string, "green" | "orange" | "red" | "grey">;
  pingTone: (s: PingSample | null) => "none" | "good" | "ok" | "bad";
  pingTotal: PingSample | null;
  toneText: Record<string, string>;
  fmtPing: (s: PingSample | null) => string;
  pingHistory: Array<PingPoint>;
  latency: string;
  banner: string | null;
}

export default function ServerInfo({
  state,
  openShare,
  setMoreOpen,
  searchOpen,
  query,
  setQuery,
  setSearchOpen,
  recovering,
  online,
  maxClients,
  toneTag,
  pingTone,
  pingTotal,
  toneText,
  fmtPing,
  pingHistory,
  latency,
  banner,
}: Props) {
  return (
    <header className="sh-rail-head">
          <div className="sh-server-row">
            <div className="sh-server-info">
              <div className="sh-server-name" title={state.serverName}>
                {state.serverName || '未命名服务器'}
              </div>
              <div className="sh-server-addr" title={state.address}>
                {state.address}
              </div>
            </div>
            <Button className="sh-share-btn btn-semi" htmlType="button" title="分享连接" onClick={() => void openShare()}>
              <IconShare />
            </Button>
            <Button className="sh-more-btn btn-semi" htmlType="button" title="更多" onClick={() => setMoreOpen((v) => !v)}>
              <IconMore />
            </Button>
          </div>

          <div className="sh-server-status">
            {searchOpen ? (
              <Input
                className="sh-search sh-search-inline"
                value={query}
                onChange={(value) => setQuery(value)}
                onBlur={() => {
                  setSearchOpen(false);
                  setQuery('');
                }}
                placeholder="搜索频道或成员"
                autoFocus
              />
            ) : (
              <div className="sh-badges">
                <span className="sh-pill sh-pill-online">
                  <span className="sh-pill-dot" />
                  {recovering ? '断线前在线' : '在线'} {online}
                  {maxClients != null ? ` / ${maxClients}` : ''}
                </span>
                <Popover
                  trigger="hover"
                  position="bottomLeft"
                  showArrow={false}
                  style={{ padding: '12px 12px', borderRadius: 12 }}
                  content={
                    <div className="sh-lat-panel">
                      <div className="sh-lat-head">
                        <Typography.Text strong className="sh-lat-title">
                          连接状态
                        </Typography.Text>
                        <Tag size="small" type="light" color={toneTag[pingTone(pingTotal)]}>
                          {toneText[pingTone(pingTotal)]}
                        </Tag>
                      </div>
                      <div className="sh-lat-total">
                        <Typography.Text type="tertiary" size="small" className="sh-lat-key">
                          <IconPulse size="small" className="sh-lat-ico" />
                          总延迟
                        </Typography.Text>
                        <Typography.Text strong className="sh-lat-total-val">
                          {fmtPing(pingTotal)}
                        </Typography.Text>
                      </div>
                      <LatencyChart points={pingHistory} />
                    </div>
                  }
                >
                  <span className="sh-pill sh-pill-latency">{latency}</span>
                </Popover>
              </div>
            )}
            <Button
              className="sh-status-search btn-semi"
              htmlType="button"
              title={searchOpen ? '关闭搜索' : '搜索频道或成员'}
              onClick={() => {
                if (searchOpen) {
                  setSearchOpen(false);
                  setQuery('');
                } else {
                  setSearchOpen(true);
                }
              }}
            >
              {searchOpen ? <IconClose size="small" /> : <IcSearch />}
            </Button>
          </div>

          {banner ? (
            <img className="sh-server-banner" src={banner} alt="服务器封面" />
          ) : (
            <div className="sh-server-banner sh-server-banner-empty">
              <span>{initial(state.serverName || '回')}</span>
            </div>
          )}
        </header>
  );
}
