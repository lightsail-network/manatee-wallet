import { useCallback, useEffect, useMemo, useState } from 'react';
import { networkConfig } from '../../config/networks';
import { useNetworkId } from '../../app/network';
import type { Contact } from '../../lib/contacts';
import { useWalletService } from '../../wallet/context';

/** The saved addresses, once read (null before), and a way to replace them that says whether the browser kept them. */
export function useContacts(): { list: Contact[] | null; save: (next: Contact[]) => Promise<boolean> } {
  const service = useWalletService();
  const [list, setList] = useState<Contact[] | null>(null);
  useEffect(() => {
    let live = true;
    void service.getContacts().then((read) => {
      if (live) setList(read);
    });
    return () => {
      live = false;
    };
  }, [service]);
  const save = useCallback(
    async (next: Contact[]) => {
      try {
        await service.saveContacts(next);
      } catch {
        return false;
      }
      setList(next);
      return true;
    },
    [service],
  );
  return { list, save };
}

/** The passphrase of the network this build runs on: a list of contacts names it. */
export function useNetworkPassphrase(): string {
  const network = useNetworkId();
  return useMemo(() => networkConfig(network).networkPassphrase, [network]);
}
