'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  type ReactNode,
} from 'react';
import {
  StellarWalletsKit,
  KitEventType,
} from '@creit-tech/stellar-wallets-kit';
import { defaultModules } from '@creit-tech/stellar-wallets-kit/modules/utils';
import { Horizon } from '@stellar/stellar-sdk';
import type { WalletState, WalletAction } from '@/types/wallet';
import {
  HORIZON_URL,
  STELLAR_NETWORK,
  STELLAR_NETWORK_PASSPHRASE,
} from '@/lib/constants';

const horizon = new Horizon.Server(HORIZON_URL);

const initialState: WalletState = {
  status: 'idle',
  address: null,
  balance: null,
  networkPassphrase: null,
  error: null,
};

function walletReducer(state: WalletState, action: WalletAction): WalletState {
  switch (action.type) {
    case 'CONNECT_START':
      return { ...state, status: 'connecting', error: null };
    case 'CONNECT_SUCCESS':
      return {
        ...state,
        status: 'connected',
        address: action.address,
        networkPassphrase: action.networkPassphrase,
        error: null,
      };
    case 'CONNECT_ERROR':
      return { ...state, status: 'idle', error: action.error };
    case 'DISCONNECT':
      return { ...initialState, status: 'disconnected' };
    case 'BALANCE_UPDATED':
      return { ...state, balance: action.balance };
    case 'NETWORK_MISMATCH':
      return {
        ...state,
        error: `Wrong network detected. Expected ${action.expected}, got "${action.actual}".`,
      };
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

interface WalletContextType {
  state: WalletState;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
}

const WalletContext = createContext<WalletContextType | null>(null);

async function fetchBalance(address: string): Promise<string> {
  const account = await horizon.loadAccount(address);
  const balance =
    account.balances.find((b) => b.asset_type === 'native')?.balance ?? '0';
  return balance;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(walletReducer, initialState);

  useEffect(() => {
    StellarWalletsKit.init({
      modules: defaultModules(),
      network: STELLAR_NETWORK,
      authModal: {
        showInstallLabel: true,
        hideUnsupportedWallets: false,
      },
    });

    const unsubState = StellarWalletsKit.on(
      KitEventType.STATE_UPDATED,
      (event) => {
        if (event.payload.address) {
          const networkMatch =
            event.payload.networkPassphrase === STELLAR_NETWORK_PASSPHRASE;
          if (!networkMatch) {
            dispatch({
              type: 'NETWORK_MISMATCH',
              expected: STELLAR_NETWORK_PASSPHRASE,
              actual: event.payload.networkPassphrase,
            });
            return;
          }
          dispatch({
            type: 'CONNECT_SUCCESS',
            address: event.payload.address,
            networkPassphrase: event.payload.networkPassphrase,
          });
        }
      },
    );

    const unsubDisconnect = StellarWalletsKit.on(
      KitEventType.DISCONNECT,
      () => {
        dispatch({ type: 'DISCONNECT' });
      },
    );

    return () => {
      unsubState();
      unsubDisconnect();
    };
  }, []);

  useEffect(() => {
    if (state.status === 'connected' && state.address) {
      fetchBalance(state.address)
        .then((balance) => dispatch({ type: 'BALANCE_UPDATED', balance }))
        .catch(() => {
          /* balance fetch is non-blocking */
        });
    }
  }, [state.status, state.address]);

  const connect = useCallback(async () => {
    try {
      dispatch({ type: 'CONNECT_START' });

      const CONNECT_TIMEOUT = 60000;

      const result = (await Promise.race([
        StellarWalletsKit.authModal(),
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error('Wallet connection timed out')),
            CONNECT_TIMEOUT,
          ),
        ),
      ])) as { address: string };

      if (result?.address) {
        dispatch({
          type: 'CONNECT_SUCCESS',
          address: result.address,
          networkPassphrase: STELLAR_NETWORK_PASSPHRASE,
        });
        return;
      }

      dispatch({
        type: 'CONNECT_ERROR',
        error: 'No address returned from wallet',
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err
            ? String(err.message)
            : 'Failed to connect wallet';

      if (
        message.toLowerCase().includes('closed') ||
        message.toLowerCase().includes('user') ||
        message.toLowerCase().includes('cancelled') ||
        message.toLowerCase().includes('rejected')
      ) {
        dispatch({ type: 'DISCONNECT' });
        return;
      }
      dispatch({ type: 'CONNECT_ERROR', error: message });
    }
  }, []);

  const disconnect = useCallback(async () => {
    try {
      await StellarWalletsKit.disconnect();
      dispatch({ type: 'DISCONNECT' });
    } catch {
      dispatch({ type: 'DISCONNECT' });
    }
  }, []);

  return (
    <WalletContext.Provider value={{ state, connect, disconnect }}>
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet() {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error('useWallet must be used within a WalletProvider');
  }
  return ctx;
}
