import type { AccountHandlers } from "./contracts";
import { rememberAccount } from "../account";
import { useCallback, useState } from "react";
import { Toast } from "@douyinfe/semi-ui";
import { showError } from "../feedback";
import { emptyBookmarks, emptyCloud, emptyContacts, guestAccount, type AccountState, type BookmarksMessage, type CloudChat, type CloudState, type ContactsMessage, type Friend } from "../protocol";
import { forgetAccount, removeAccountAvatar, uploadAccountAvatar } from "../account";
import type { UseGatewayStateResult, UseGatewayResult } from "./useGateway";
import type { UseRecoveryStateResult } from "./useRecovery";

export function useAccountState() {

  // 账号独立于语音连接：离开服务器后这条 WebSocket 还留着，账号、书签和好友继续可用
  const [account, setAccount] = useState<AccountState>(() => guestAccount());

  const [bookmarks, setBookmarks] = useState<BookmarksMessage>(() => emptyBookmarks());

  const [friends, setFriends] = useState<ContactsMessage>(() => emptyContacts());

  // 好友云聊天：登录后才连得上；连上后和好友一对一聊
  const [cloud, setCloud] = useState<CloudState>(() => emptyCloud());

  const [cloudChat, setCloudChat] = useState<CloudChat | null>(null);

  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const accountHandlers: AccountHandlers = {
    onAccount: (s) => {
          setAccount(s);
          // 记住的登录已经失效（过期或被别的设备撤销）：顺手删掉 cookie，别每次开页都白试一次。
          if (s.phase === 'guest' && s.error === 'MYTS_103') void forgetAccount();
        },
    onRemember: (resume) => void rememberAccount(resume),
    onBookmarks: setBookmarks,
    onContacts: setFriends,
    onCloud: setCloud,
    onCloudChat: (msg) => {
          setCloudChat(msg);
          setCloudNotice(msg.errorText ?? null);
        },
    onCloudMessage: (e) => {
          setCloudChat((prev) =>
            prev && prev.roomId === e.roomId
              ? { ...prev, messages: [...prev.messages, e.message] }
              : prev,
          );
        },
    onCloudSend: (s) => setCloudNotice(s.ok ? null : s.errorText ?? '发送失败'),
  };

  return {
    accountHandlers,
    account,
    setAccount,
    bookmarks,
    setBookmarks,
    friends,
    setFriends,
    cloud,
    setCloud,
    cloudChat,
    setCloudChat,
    cloudNotice,
    setCloudNotice,
  };
}

export type UseAccountStateResult = ReturnType<typeof useAccountState>;

type UseAccountDeps =
  Pick<UseGatewayStateResult, "tokenNeeded" | "token" | "setError" | "stateRef" | "gatewayRef"> &
  Pick<UseAccountStateResult, "setAccount" | "account"> &
  Pick<UseGatewayResult, "openGatewayWithWake" | "disconnect"> &
  Pick<UseRecoveryStateResult, "recovery">;

export function useAccount(deps: UseAccountDeps) {
  const {
    tokenNeeded,
    token,
    setError,
    stateRef,
    gatewayRef,
    setAccount,
    account,
    openGatewayWithWake,
    disconnect,
    recovery,
  } = deps;

  const accountLogin = useCallback(
    async (email: string, password: string, otp: string) => {
      if (tokenNeeded && !token.trim()) {
        showError('先填网关访问口令');
        return;
      }
      setAccount({ ...guestAccount(), phase: 'busy' });
      try {
        const g = await openGatewayWithWake(tokenNeeded ? token : '');
        g.accountLogin(email, password, otp);
      } catch (e) {
        setAccount(guestAccount());
        // 1008（网关口令不对）已由 onClose 统一报错，这里不再重复弹提示；其余（如连不上网关）补一条
        if ((e as { code?: number })?.code !== 1008) {
          setError((prev) => prev ?? (e instanceof Error ? e.message : String(e)));
        }
      }
    },
    [openGatewayWithWake, setAccount, setError, token, tokenNeeded],
  );

  const accountLogout = useCallback(() => {
    if (stateRef.current || recovery.active) disconnect();
    // 显式退出：网关丢掉会话，浏览器删掉 cookie，下次打开就要重新输密码。
    void forgetAccount();
    const g = gatewayRef.current;
    if (g?.isOpen) g.accountLogout();
    else setAccount(guestAccount());
  }, [disconnect, gatewayRef, recovery.active, setAccount, stateRef]);

  const accountRefresh = useCallback(() => {
    gatewayRef.current?.accountRefresh();
  }, [gatewayRef]);

  const changeAccountAvatar = useCallback(
    async (file: File) => {
      const token = account.fileToken;
      if (!token) {
        showError('账号还没准备好，稍后再试');
        return;
      }
      const error = await uploadAccountAvatar(file, token);
      if (error) showError(error);
      else Toast.success('头像已更新');
    },
    [account.fileToken],
  );

  const removeAccountAvatarNow = useCallback(async () => {
    const token = account.fileToken;
    if (!token) {
      showError('账号还没准备好，稍后再试');
      return;
    }
    const error = await removeAccountAvatar(token);
    if (error) showError(error);
    else Toast.success('账号头像已删除');
  }, [account.fileToken]);

  // 好友云聊天的动作都通过网关连接发出去，用 ref 拿最新那条
  const cloudConnect = useCallback(() => gatewayRef.current?.cloudConnect(), [gatewayRef]);

  const cloudDisconnect = useCallback(() => gatewayRef.current?.cloudDisconnect(), [gatewayRef]);

  const cloudOpen = useCallback((friend: Friend) => gatewayRef.current?.cloudOpen(friend.id), [gatewayRef]);

  const cloudSendTo = useCallback(
    (roomId: string, text: string) => gatewayRef.current?.cloudSend(roomId, text),
    [gatewayRef],
  );

  const cloudLoadHistory = useCallback((roomId: string) => gatewayRef.current?.cloudHistory(roomId), [gatewayRef]);
  return {
    accountLogin,
    accountLogout,
    accountRefresh,
    changeAccountAvatar,
    removeAccountAvatarNow,
    cloudConnect,
    cloudDisconnect,
    cloudOpen,
    cloudSendTo,
    cloudLoadHistory,
  };
}

export type UseAccountResult = ReturnType<typeof useAccount>;
