// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import {
  Box,
  Chip,
  Divider,
  LinearProgress,
  List,
  ListItem,
  ListItemText,
  Typography,
} from '@mui/material';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlineOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import type { AiTestResult, Image, OutputImage } from '@/types';
import { pageModule } from '@/modules';
import { formatFileSize, formatDimensions, formatSizeDelta, formatDateTime } from '@/utils/format';

interface DifferencesPanelProps {
  original: Image;
  processed: OutputImage;
  /** Pass the full variant for additional processed details. */
  variant?: OutputImage;
  jobSnapshot?: Record<string, unknown> | null;
  fullWidth?: boolean;
}

function DiffRow({
  label,
  originalValue,
  processedValue,
  changed,
  color,
}: {
  label: string;
  originalValue: string;
  processedValue: string;
  changed: boolean;
  color?: 'success.main' | 'error.main';
}) {
  return (
    <ListItem sx={{ py: 0.5, px: 0 }}>
      <ListItemText
        primary={label}
        secondary={
          changed ? (
            <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>
                {originalValue}
              </Typography>
              <ArrowForwardIcon sx={{ fontSize: 14, color: 'text.disabled' }} />
              <Typography
                component="span"
                variant="body2"
                sx={{ fontWeight: 600, color: color ?? 'text.accent' }}
              >
                {processedValue}
              </Typography>
            </Box>
          ) : (
            <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>
              No change
            </Typography>
          )
        }
        slotProps={{ primary: { variant: 'caption', sx: { color: 'text.secondary' } } }}
      />
    </ListItem>
  );
}

export function AttributeRow({
  label,
  value,
}: {
  label: string;
  value: string | number | null | undefined;
}) {
  if (value == null || value === '') return null;
  return (
    <ListItem sx={{ py: 0.5, px: 0 }}>
      <ListItemText
        primary={label}
        secondary={String(value)}
        slotProps={{
          primary: { variant: 'caption', sx: { color: 'text.secondary' } },
          secondary: { variant: 'body2', sx: { color: 'text.primary' } },
        }}
      />
    </ListItem>
  );
}

const overallPercent = (score: number) => `${(score * 100).toFixed(1)}%`;

function getScoreColor(score: number): 'success.main' | 'warning.main' | 'error.main' {
  if (score < 0.3) return 'success.main';
  if (score <= 0.6) return 'warning.main';
  return 'error.main';
}

function getBarColor(score: number): 'success' | 'warning' | 'error' {
  if (score < 0.3) return 'success';
  if (score <= 0.6) return 'warning';
  return 'error';
}

function TestStatusIcon({ score }: { score: number }) {
  if (score < 0.3) return <CheckCircleOutlineIcon sx={{ fontSize: 14, color: 'success.main' }} />;
  if (score <= 0.6) return <WarningAmberIcon sx={{ fontSize: 14, color: 'warning.main' }} />;
  return <ErrorOutlineIcon sx={{ fontSize: 14, color: 'error.main' }} />;
}

export default function DifferencesPanel({
  original,
  processed,
  variant,
  jobSnapshot,
  fullWidth = false,
}: DifferencesPanelProps) {
  const sizeDelta = formatSizeDelta(original.file_size, processed.file_size);
  const dimsChanged = original.width !== processed.width || original.height !== processed.height;
  const origFormat = (original.content_type ?? '').replace('image/', '').toUpperCase();
  const procFormat = (processed.format ?? '').toUpperCase();
  const formatChanged = origFormat !== procFormat;

  const { AppliedRows, AppliedSection } = pageModule;

  // AI score comparison data. What changed, and which way, goes by the numbers as they are shown
  const origTests = original.ai_score_details ?? [];
  const procTests = processed.ai_score_details ?? [];

  // Use variant for extra details if provided
  const v = variant ?? processed;

  return (
    <Box
      sx={{
        width: fullWidth ? '100%' : 320,
        flexShrink: 0,
        borderLeft: fullWidth ? 0 : 1,
        borderTop: fullWidth ? 1 : 0,
        borderColor: 'divider',
        overflow: 'auto',
        bgcolor: 'background.paper',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Header */}
      <Box sx={{ px: 2, py: 1, borderBottom: 1, borderColor: 'divider', flexShrink: 0 }}>
        <Chip
          icon={<CompareArrowsIcon />}
          label="DIFFERENCES"
          size="small"
          color="warning"
          sx={{ fontWeight: 700, letterSpacing: 0.5 }}
        />
      </Box>

      {/* Scrollable content */}
      <Box sx={{ px: 2, py: 1, flex: 1, overflow: 'auto' }}>
        {/* Processed details */}
        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
          Processed Details
        </Typography>
        <List dense disablePadding>
          <AttributeRow label="Preset" value={v.preset_label || 'Custom'} />
          <AttributeRow label="Dimensions" value={formatDimensions(v.width, v.height)} />
          <AttributeRow label="Format" value={(v.format ?? '').toUpperCase()} />
          {v.quality > 0 && <AttributeRow label="Quality" value={`${v.quality}`} />}
          <AttributeRow label="File Size" value={formatFileSize(v.file_size)} />
          <AttributeRow label="Created" value={formatDateTime(v.created_at)} />
          {AppliedRows && jobSnapshot && <AppliedRows snapshot={jobSnapshot} />}
        </List>

        {/* File changes */}
        <Divider sx={{ my: 1 }} />
        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
          File Changes
        </Typography>
        <List dense disablePadding>
          <DiffRow
            label="File Size"
            originalValue={formatFileSize(original.file_size)}
            processedValue={`${formatFileSize(processed.file_size)} (${sizeDelta.text})`}
            changed={sizeDelta.direction !== 'same'}
            color={sizeDelta.direction === 'decrease' ? 'success.main' : 'error.main'}
          />
          <DiffRow
            label="Dimensions"
            originalValue={formatDimensions(original.width, original.height)}
            processedValue={formatDimensions(processed.width, processed.height)}
            changed={dimsChanged}
          />
          <DiffRow
            label="Format"
            originalValue={origFormat || 'Unknown'}
            processedValue={procFormat || 'Unknown'}
            changed={formatChanged}
          />
        </List>

        {AppliedSection && jobSnapshot && <AppliedSection snapshot={jobSnapshot} />}

        {/* AI Score Comparison -- before vs after */}
        {(original.ai_detection_score != null || processed.ai_detection_score != null) && (
          <>
            <Divider sx={{ my: 1 }} />
            <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
              AI Score Comparison
            </Typography>

            {/* Composite score comparison */}
            {original.ai_detection_score != null && processed.ai_detection_score != null && (
              <Box sx={{ mb: 1 }}>
                <DiffRow
                  label="Overall AI Score"
                  originalValue={overallPercent(original.ai_detection_score)}
                  processedValue={overallPercent(processed.ai_detection_score)}
                  changed={
                    overallPercent(original.ai_detection_score) !==
                    overallPercent(processed.ai_detection_score)
                  }
                  color={
                    processed.ai_detection_score < original.ai_detection_score
                      ? 'success.main'
                      : 'error.main'
                  }
                />
              </Box>
            )}

            {/* Per-test comparison */}
            {origTests.length > 0 && procTests.length > 0 && (
              <>
                <Typography
                  variant="caption"
                  sx={{ color: 'text.secondary', display: 'block', mb: 0.5, fontWeight: 600 }}
                >
                  Per-test comparison:
                </Typography>
                {origTests.map((origTest: AiTestResult) => {
                  const procTest = procTests.find((t: AiTestResult) => t.key === origTest.key);
                  const procScore = procTest?.score ?? origTest.score;
                  const delta = Math.round(procScore * 100) - Math.round(origTest.score * 100);

                  return (
                    <Box key={origTest.key} sx={{ mb: 0.75 }}>
                      <Box
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          mb: 0.25,
                        }}
                      >
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <TestStatusIcon score={procScore} />
                          <Typography variant="caption" sx={{ fontSize: '0.6rem' }}>
                            {origTest.label}
                          </Typography>
                        </Box>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <Typography
                            variant="caption"
                            sx={{ fontSize: '0.6rem', color: 'text.secondary' }}
                          >
                            {(origTest.score * 100).toFixed(0)}%
                          </Typography>
                          <ArrowForwardIcon sx={{ fontSize: 10, color: 'text.disabled' }} />
                          <Typography
                            variant="caption"
                            sx={{
                              fontWeight: 600,
                              fontSize: '0.6rem',
                              color: getScoreColor(procScore),
                            }}
                          >
                            {(procScore * 100).toFixed(0)}%
                          </Typography>
                          {delta !== 0 && (
                            <Typography
                              variant="caption"
                              sx={{
                                fontSize: '0.55rem',
                                color: delta < 0 ? 'success.main' : 'error.main',
                              }}
                            >
                              ({delta > 0 ? '+' : ''}
                              {delta})
                            </Typography>
                          )}
                        </Box>
                      </Box>
                      {/* Stacked bars: original (faded) and processed (solid) */}
                      <Box sx={{ position: 'relative' }}>
                        <LinearProgress
                          variant="determinate"
                          value={origTest.score * 100}
                          sx={{
                            height: 2,
                            borderRadius: 1,
                            backgroundColor: 'action.hover',
                            opacity: 0.4,
                          }}
                          color={getBarColor(origTest.score)}
                        />
                        <LinearProgress
                          variant="determinate"
                          value={procScore * 100}
                          color={getBarColor(procScore)}
                          sx={{
                            height: 3,
                            borderRadius: 1.5,
                            backgroundColor: 'action.hover',
                            mt: 0.25,
                          }}
                        />
                      </Box>
                    </Box>
                  );
                })}
              </>
            )}

            {/* If only original has scores */}
            {original.ai_detection_score != null && processed.ai_detection_score == null && (
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                Processed image has not been scored yet. Re-process to generate scores.
              </Typography>
            )}
          </>
        )}
      </Box>
    </Box>
  );
}
