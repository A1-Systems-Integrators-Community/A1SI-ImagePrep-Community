// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Avatar,
  Box,
  Button,
  CircularProgress,
  List,
  ListItem,
  ListItemAvatar,
  ListItemText,
  Typography,
} from '@mui/material';
import ImageIcon from '@mui/icons-material/Image';
import DeletedIcon from '@mui/icons-material/RestoreFromTrashOutlined';
import * as api from '@/api/endpoints';
import EmptyState from '@/components/common/EmptyState';
import PageHeader from '@/components/common/PageHeader';
import { pageModule, type DeletedGroup } from '@/modules';
import { useAuthStore } from '@/store/auth';
import { useNotificationsStore } from '@/store/notifications';
import type { Image } from '@/types';
import { apiErrorDetail } from '@/utils/apiError';
import { formatDate } from '@/utils/format';
import { extractCursor } from '@/utils/pagination';

/** The most ids one `bulk-restore` takes. */
const RESTORE_CHUNK = 500;

interface Deleted {
  images: Image[];
  total: number;
  next: string | null;
  /** What a module lists: the kinds with something in them. */
  others: readonly DeletedGroup[];
}

const erasedOn = (purgeAt: string | undefined) =>
  purgeAt ? `Erased on ${formatDate(purgeAt)}` : undefined;

function Row({
  name,
  purgeAt,
  picture,
  icon,
  busy,
  onRestore,
}: {
  name: string;
  purgeAt?: string;
  picture?: string | null;
  icon: ReactNode;
  busy: boolean;
  onRestore: () => void;
}) {
  return (
    <ListItem
      divider
      secondaryAction={
        <Button size="small" disabled={busy} onClick={onRestore} aria-label={`Restore ${name}`}>
          Restore
        </Button>
      }
    >
      <ListItemAvatar>
        <Avatar variant="rounded" src={picture ?? undefined} alt="">
          {icon}
        </Avatar>
      </ListItemAvatar>
      <ListItemText
        primary={name}
        secondary={erasedOn(purgeAt)}
        slotProps={{ primary: { noWrap: true, title: name } }}
      />
    </ListItem>
  );
}

/** What was deleted in the last 30 days, with the way back (the API keeps it that long). */
export default function RecentlyDeleted() {
  const orgId = useAuthStore((s) => s.orgId);
  const addToast = useNotificationsStore((s) => s.addToast);
  const [data, setData] = useState<Deleted | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // the newest read of the lists: an older one that answers late is dropped
  const latest = useRef(0);

  /** Resolves once what is shown is the answer, or why there is none. */
  const load = useCallback(() => {
    const mine = ++latest.current;
    return Promise.all([
      api.listDeletedImages(),
      pageModule.deleted?.() ?? Promise.resolve([]),
    ]).then(
      ([images, others]) => {
        if (mine !== latest.current) return;
        setError(null);
        setData({
          images: images.data.results,
          total: images.data.count ?? images.data.results.length,
          next: extractCursor(images.data.next),
          others: others.filter((group) => group.items.length > 0),
        });
      },
      (err: unknown) => {
        if (mine === latest.current) {
          setError(apiErrorDetail(err) ?? 'Failed to load what was deleted');
        }
      },
    );
  }, []);

  useEffect(() => {
    void load();
  }, [load, orgId]);

  /** Runs one restore, says how it went and reads the lists again: what is shown is what the API has. */
  const run = useCallback(
    async (restore: () => Promise<string>, failed: string) => {
      setBusy(true);
      try {
        addToast({ message: await restore(), severity: 'success' });
      } catch (err) {
        const reason = apiErrorDetail(err);
        addToast({ message: reason ? `${failed}: ${reason}` : failed, severity: 'error' });
      }
      // busy until the lists are current: a stale row must not be restored twice
      await load();
      setBusy(false);
    },
    [addToast, load],
  );

  const restoreImages = (ids: string[]) =>
    run(async () => {
      let restored = 0;
      for (let at = 0; at < ids.length; at += RESTORE_CHUNK) {
        const { data: answer } = await api.restoreImages(ids.slice(at, at + RESTORE_CHUNK));
        restored += answer.restored_count;
      }
      // fewer than asked: some passed their 30 days while the page was open
      if (restored === 0) throw new Error('nothing restored');
      return restored === 1 ? 'Image restored' : `Restored ${restored} images`;
    }, 'Failed to restore');

  const loadMore = async (cursor: string) => {
    setBusy(true);
    try {
      const { data: page } = await api.listDeletedImages(cursor);
      setData(
        (now) =>
          now && {
            ...now,
            images: [...now.images, ...page.results],
            next: extractCursor(page.next),
          },
      );
    } catch (err) {
      addToast({ message: apiErrorDetail(err) ?? 'Failed to load more', severity: 'error' });
    }
    setBusy(false);
  };

  const empty = data !== null && data.images.length === 0 && data.others.length === 0;

  return (
    <Box>
      <PageHeader
        title="Recently deleted"
        subtitle="What you delete is kept for 30 days, then erased."
        actions={
          data && data.images.length > 1 ? (
            <Button
              size="small"
              disabled={busy}
              onClick={() => void restoreImages(data.images.map((image) => image.id))}
            >
              {data.next ? `Restore these ${data.images.length} images` : 'Restore all images'}
            </Button>
          ) : undefined
        }
      />
      {error && (
        <Alert
          severity="error"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={() => void load()}>
              Retry
            </Button>
          }
        >
          {error}
        </Alert>
      )}
      {data === null ? (
        !error && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
            <CircularProgress aria-label="Loading what was deleted" />
          </Box>
        )
      ) : empty ? (
        <EmptyState
          icon={<DeletedIcon sx={{ fontSize: 48 }} />}
          title="Nothing was deleted lately"
        />
      ) : (
        <>
          {data.others.map((group) => (
            <Box key={group.label} component="section" aria-label={group.label} sx={{ mb: 3 }}>
              <Typography variant="subtitle2" component="h2">
                {group.title}
              </Typography>
              <List dense>
                {group.items.map((item) => (
                  <Row
                    key={item.id}
                    name={item.name}
                    purgeAt={item.purgeAt}
                    icon={item.icon}
                    busy={busy}
                    onRestore={() => void run(item.restore, item.failed)}
                  />
                ))}
              </List>
            </Box>
          ))}
          {data.images.length > 0 && (
            <Box component="section" aria-label="Deleted images">
              <Typography variant="subtitle2" component="h2">
                Images ({data.total.toLocaleString()})
              </Typography>
              <List dense>
                {data.images.map((image) => (
                  <Row
                    key={image.id}
                    name={image.filename}
                    purgeAt={image.purge_at}
                    picture={image.thumbnails['200'] ?? image.thumbnails['96']}
                    icon={<ImageIcon />}
                    busy={busy}
                    onRestore={() => void restoreImages([image.id])}
                  />
                ))}
              </List>
              {data.next && (
                <Button disabled={busy} onClick={() => void loadMore(data.next!)}>
                  Load more
                </Button>
              )}
            </Box>
          )}
        </>
      )}
    </Box>
  );
}
