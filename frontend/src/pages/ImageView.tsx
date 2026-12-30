// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Tab,
  Tabs,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import ArrowBackIcon from '@mui/icons-material/ArrowBack';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlineOutlined';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import InfoIcon from '@mui/icons-material/Info';
import ImageViewer from '@/components/ImageViewer/ImageViewer';
import AttributePanel from '@/components/ImageViewer/AttributePanel';
import CompareViewer from '@/components/ImageViewer/CompareViewer';
import DifferencesPanel from '@/components/ImageViewer/DifferencesPanel';
import VariantList from '@/components/ImageViewer/VariantList';
import VariantSelectorPane from '@/components/ImageViewer/VariantSelectorPane';
import { getImage, getJob, listImageOutputs, getProcessingHistory } from '@/api/endpoints';
import { useLinkRefresh } from '@/hooks/useLinkRefresh';
import { useNotificationsStore } from '@/store/notifications';
import { formatDateTime } from '@/utils/format';
import { pageModule } from '@/modules';
import type { Image, OutputImage, ProcessingHistoryEntry } from '@/types';
import { upscaleFallbackNote } from '@/utils/upscaleHistory';
import { STATUSBAR_HEIGHT, TITLEBAR_HEIGHT, clearOfWindowButtons } from '@/utils/windowFrame';

type ViewTab = 'original' | 'variants' | 'compare' | 'history';

/**
 * Browsers can't show every original (a TIFF), so the API serves the largest thumbnail as
 * `file_url`, and none until a worker has made it. The page asks again every 5 s, for up to two
 * minutes.
 */
const PREVIEW_POLL_MS = 5000;
const PREVIEW_POLL_LIMIT = 24;

/** The file type the viewer shows a thumbnail of in place of the original; null when it shows the original. */
function previewedTypeOf(image: Image): string | null {
  const name = pageModule.fileTypeWords?.(image)?.name;
  return name ?? (image.content_type === 'image/tiff' ? 'TIFF' : null);
}

/** The history row's line saying why an upscale fell back to Lanczos, if it did. */
function FallbackNote({ parameters }: { parameters: Record<string, unknown> }) {
  const note = upscaleFallbackNote(parameters);
  if (!note) return null;
  return (
    <Typography
      variant="caption"
      role="note"
      sx={{ color: 'warning.main', flexBasis: '100%', pl: 4 }}
    >
      {note}
    </Typography>
  );
}

export default function ImageView() {
  const { batchId, id } = useParams<{ batchId: string; id: string }>();
  const navigate = useNavigate();
  const addToast = useNotificationsStore((s) => s.addToast);
  const theme = useTheme();
  const isWide = useMediaQuery(theme.breakpoints.up('md'));

  const [image, setImage] = useState<Image | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [panelOpen, setPanelOpen] = useState(true);
  const [activeTab, setActiveTab] = useState<ViewTab>('original');

  // Compare state
  const [compareVariant, setCompareVariant] = useState<OutputImage | null>(null);
  const [variants, setVariants] = useState<OutputImage[]>([]);
  const [variantsLoaded, setVariantsLoaded] = useState(false);
  const [compareJobSnapshot, setCompareJobSnapshot] = useState<Record<string, unknown> | null>(
    null,
  );

  // Variant pane state
  const [variantPaneOpen, setVariantPaneOpen] = useState(true);

  // History state
  const [history, setHistory] = useState<ProcessingHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // The image on screen, so a link refresh that lands after the page moved to another image is dropped.
  const shownId = useRef(id);
  useEffect(() => {
    shownId.current = id;
  }, [id]);

  // Image links expire 60-75 minutes after they arrive (`useLinkRefresh`). When the original or a variant fails
  // to load after that, fetch the image again, and the variants too once they're loaded.
  const refetchLinks = useCallback(async () => {
    if (!id) return;
    const [imageRes, outputsRes] = await Promise.all([
      getImage(id),
      variantsLoaded ? listImageOutputs(id) : null,
    ]);
    if (shownId.current !== id) return;
    setImage(imageRes.data);
    if (outputsRes) {
      const fresh = outputsRes.data;
      setVariants(fresh);
      setCompareVariant((prev) => (prev && fresh.find((v) => v.id === prev.id)) ?? prev);
    }
  }, [id, variantsLoaded]);
  const { markFetched, onLinkError } = useLinkRefresh(refetchLinks);

  useEffect(() => {
    if (!id) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading flag for an async fetch; the synchronous set is the intended spinner UX.
    setIsLoading(true);
    getImage(id)
      .then(({ data }) => {
        setImage(data);
        markFetched();
        setIsLoading(false);
      })
      .catch(() => {
        addToast({ message: 'Failed to load image', severity: 'error' });
        setIsLoading(false);
      });
  }, [id, addToast, markFetched]);

  // Such an image shows a preview: poll until its thumbnails exist. The count belongs to one image id.
  const previewedType = image === null ? null : previewedTypeOf(image);
  const previewPending = previewedType !== null && !image?.file_url;
  const [previewPolls, setPreviewPolls] = useState({ id, count: 0 });
  const previewPollCount = previewPolls.id === id ? previewPolls.count : 0;
  const previewGaveUp = previewPollCount >= PREVIEW_POLL_LIMIT;

  useEffect(() => {
    if (!id || !previewPending || previewGaveUp) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      getImage(id)
        .then(({ data }) => {
          if (!cancelled) setImage(data);
        })
        .catch(() => undefined)
        .finally(() => {
          if (!cancelled) setPreviewPolls({ id, count: previewPollCount + 1 });
        });
    }, PREVIEW_POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, previewPending, previewGaveUp, previewPollCount]);

  // Load the variants once the Variants or Compare tab opens. The Variants tab's cards come from
  // VariantList's own fetch, so Compare on a card can be clicked before this one answers: the
  // newest variant is only a default, applied through an update that keeps a variant already chosen.
  useEffect(() => {
    if (!id || variantsLoaded) return;
    if (activeTab !== 'compare' && activeTab !== 'variants') return;
    let cancelled = false;
    listImageOutputs(id)
      .then(({ data }) => {
        if (cancelled) return;
        setVariants(data);
        setVariantsLoaded(true);
        setCompareVariant((chosen) => chosen ?? data[0] ?? null);
      })
      .catch(() => {
        if (!cancelled) addToast({ message: 'Failed to load variants', severity: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [id, activeTab, variantsLoaded, addToast]);

  // The options of the job that made the variant on screen, where the differences panel shows something of them
  const showsJobOptions = Boolean(pageModule.AppliedRows ?? pageModule.AppliedSection);
  useEffect(() => {
    if (!compareVariant?.job || !showsJobOptions) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resets derived snapshot when the selected variant has no job; correct as-is.
      setCompareJobSnapshot(null);
      return;
    }
    getJob(compareVariant.job)
      .then(({ data }) => setCompareJobSnapshot(data.options_snapshot as Record<string, unknown>))
      .catch(() => setCompareJobSnapshot(null));
  }, [compareVariant?.job, showsJobOptions]);

  // Load history when history tab is selected
  useEffect(() => {
    if (!id || activeTab !== 'history') return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading flag for an async fetch; the synchronous set is the intended spinner UX.
    setHistoryLoading(true);
    getProcessingHistory(id)
      .then(({ data }) => {
        setHistory(data);
        setHistoryLoading(false);
      })
      .catch(() => {
        addToast({ message: 'Failed to load processing history', severity: 'error' });
        setHistoryLoading(false);
      });
  }, [id, activeTab, addToast]);

  const handleBack = useCallback(() => {
    if (batchId) {
      navigate(`/batches/${batchId}`);
    } else {
      navigate('/images');
    }
  }, [batchId, navigate]);

  const handleSelectVariant = useCallback((variant: OutputImage) => {
    setCompareVariant(variant);
    setActiveTab('compare');
  }, []);

  const handleCompare = useCallback((variant: OutputImage) => {
    setCompareVariant(variant);
    setActiveTab('compare');
  }, []);

  const handleImageUpdate = useCallback((updatedImage: Image) => {
    setImage(updatedImage);
  }, []);

  const isCompareTab = activeTab === 'compare';

  if (isLoading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '80vh' }}>
        <CircularProgress />
      </Box>
    );
  }

  if (!image) {
    return (
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          height: '80vh',
          gap: 2,
        }}
      >
        <Typography variant="h6" sx={{ color: 'text.secondary' }}>
          Image not found
        </Typography>
        <Button variant="outlined" startIcon={<ArrowBackIcon />} onClick={handleBack}>
          Go Back
        </Button>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        display: 'flex',
        height: `calc(100vh - ${STATUSBAR_HEIGHT}px)`,
        mx: -3,
        mt: -3,
        mb: -3,
      }}
    >
      {/* Main viewer area */}
      <Box
        sx={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
          minWidth: 0,
        }}
      >
        {/* Top toolbar: the window's title bar here too */}
        <Box
          component="header"
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            minHeight: TITLEBAR_HEIGHT,
            boxSizing: 'border-box',
            pl: 2,
            // With the details panel shut (or on Compare) this bar reaches the window buttons
            pr: panelOpen && !isCompareTab ? 2 : clearOfWindowButtons(16),
            bgcolor: 'background.default',
            borderBottom: 1,
            borderColor: 'divider',
            WebkitAppRegion: 'drag',
          }}
        >
          <IconButton onClick={handleBack} size="small" aria-label="Go back">
            <ArrowBackIcon />
          </IconButton>
          <Typography variant="body2" noWrap sx={{ flex: 1 }}>
            {image.filename}
          </Typography>
          {/* Hide panel toggle on Compare tab (compare has its own panels) */}
          {!isCompareTab && (
            <Tooltip title={panelOpen ? 'Hide details' : 'Show details'}>
              <IconButton
                onClick={() => setPanelOpen(!panelOpen)}
                size="small"
                aria-label="Toggle details panel"
                color={panelOpen ? 'primary' : 'default'}
              >
                <InfoIcon />
              </IconButton>
            </Tooltip>
          )}
        </Box>

        {/* Tab bar */}
        <Tabs
          value={activeTab}
          onChange={(_, value: ViewTab) => setActiveTab(value)}
          sx={{
            bgcolor: 'background.paper',
            borderBottom: 1,
            borderColor: 'divider',
            minHeight: 40,
            '& .MuiTab-root': { minHeight: 40, py: 0 },
          }}
        >
          <Tab label="Original" value="original" />
          <Tab label="Variants" value="variants" />
          <Tab label="Compare" value="compare" />
          <Tab label="History" value="history" />
        </Tabs>

        {/* Tab content */}
        <Box
          sx={{
            flex: 1,
            overflow: isCompareTab ? 'hidden' : 'auto',
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {activeTab === 'original' &&
            (image.file_url ? (
              <>
                {previewedType && (
                  <Typography
                    variant="caption"
                    data-testid="preview-note"
                    sx={{ color: 'text.secondary', px: 2, pt: 1 }}
                  >
                    A preview of the {previewedType} file. Download the original from the details
                    panel.
                  </Typography>
                )}
                <ImageViewer src={image.file_url} alt={image.filename} onError={onLinkError} />
              </>
            ) : (
              <Box
                role="status"
                sx={{
                  flex: 1,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 2,
                  p: 3,
                  textAlign: 'center',
                }}
              >
                {previewPending && !previewGaveUp && <CircularProgress size={32} />}
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  {previewedType === null
                    ? 'This image has no preview.'
                    : previewGaveUp
                      ? 'The preview isn’t ready yet. Reload the page to check again.'
                      : (pageModule.fileTypeWords?.(image)?.pending ??
                        'The preview appears once it has been made.')}
                </Typography>
                {previewedType && (
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    You can download the original from the details panel now.
                  </Typography>
                )}
              </Box>
            ))}

          {activeTab === 'variants' && id && (
            <VariantList
              imageId={id}
              onSelectVariant={handleSelectVariant}
              onCompare={handleCompare}
            />
          )}

          {isCompareTab && (
            <Box sx={{ flex: 1, display: 'flex', minHeight: 0 }}>
              {/* Comparison layout: [variant pane | slider | differences] */}
              {compareVariant && image.file_url ? (
                <>
                  {/* Left: Variant selector pane */}
                  <VariantSelectorPane
                    variants={variants}
                    selectedId={compareVariant?.id ?? null}
                    onSelect={(v) => setCompareVariant(v)}
                    collapsed={!variantPaneOpen}
                    onToggle={() => setVariantPaneOpen((p) => !p)}
                  />

                  {/* Center: Comparison slider */}
                  <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    <Box sx={{ flex: 1, minHeight: 0 }}>
                      <CompareViewer
                        originalUrl={image.file_url}
                        processedUrl={compareVariant.file_url ?? ''}
                        onImageError={onLinkError}
                      />
                    </Box>

                    {/* Stacked differences panel for narrow screens */}
                    {!isWide && (
                      <Box sx={{ borderTop: 1, borderColor: 'divider' }}>
                        <DifferencesPanel
                          original={image}
                          processed={compareVariant}
                          variant={compareVariant}
                          jobSnapshot={compareJobSnapshot}
                          fullWidth
                        />
                      </Box>
                    )}
                  </Box>

                  {/* Right: Differences panel (wide screens) */}
                  {isWide && (
                    <DifferencesPanel
                      original={image}
                      processed={compareVariant}
                      variant={compareVariant}
                      jobSnapshot={compareJobSnapshot}
                    />
                  )}
                </>
              ) : (
                <Box
                  sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flex: 1 }}
                >
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    No processed variants available for comparison
                  </Typography>
                </Box>
              )}
            </Box>
          )}

          {activeTab === 'history' && (
            <Box sx={{ p: 2 }}>
              {historyLoading ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
                  <CircularProgress size={24} />
                </Box>
              ) : history.length === 0 ? (
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                  No processing history for this image
                </Typography>
              ) : (
                <Box>
                  {history.map((entry, index) => (
                    <Box
                      key={entry.id}
                      sx={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 1,
                        py: 0.75,
                        borderBottom: 1,
                        borderColor: 'divider',
                      }}
                    >
                      <Typography
                        variant="caption"
                        sx={{
                          color: 'text.secondary',
                          width: 24,
                          textAlign: 'right',
                          flexShrink: 0,
                        }}
                      >
                        {history.length - index}
                      </Typography>
                      <Typography
                        variant="body2"
                        sx={{ fontWeight: 500, flex: 1, minWidth: 0 }}
                        noWrap
                      >
                        {entry.operation}
                      </Typography>
                      {entry.status === 'success' ? (
                        <Tooltip title="Success">
                          <CheckCircleOutlineIcon
                            sx={{ fontSize: 16, color: 'success.main', flexShrink: 0 }}
                          />
                        </Tooltip>
                      ) : (
                        <Tooltip title={entry.error_message || 'Failed'}>
                          <ErrorOutlineIcon
                            sx={{ fontSize: 16, color: 'error.main', flexShrink: 0 }}
                          />
                        </Tooltip>
                      )}
                      {(entry.duration_ms ?? 0) > 0 && (
                        <Typography
                          variant="caption"
                          sx={{ color: 'text.secondary', flexShrink: 0 }}
                        >
                          {entry.duration_ms}ms
                        </Typography>
                      )}
                      <Typography variant="caption" sx={{ color: 'text.secondary', flexShrink: 0 }}>
                        {formatDateTime(entry.created_at)}
                      </Typography>
                      <FallbackNote parameters={entry.parameters} />
                    </Box>
                  ))}
                </Box>
              )}
            </Box>
          )}
        </Box>
      </Box>

      {/* Attribute panel — hidden on Compare tab (compare has its own panels) */}
      {!isCompareTab && (
        <AttributePanel
          image={image}
          open={panelOpen}
          onClose={() => setPanelOpen(false)}
          onImageUpdate={handleImageUpdate}
        />
      )}
    </Box>
  );
}
