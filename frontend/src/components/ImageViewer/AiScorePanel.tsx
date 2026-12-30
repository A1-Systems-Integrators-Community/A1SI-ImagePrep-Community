// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { Box, Button, CircularProgress, Collapse, LinearProgress, Typography } from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlineOutlined';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import { useState } from 'react';
import { formatDateTime } from '@/utils/format';
import { scoreLevel, type ScoreLevel } from '@/utils/scoreLevel';
import { pageModule } from '@/modules';
import type { AiTestResult } from '@/types';

interface AiScorePanelProps {
  score: number | null;
  engine: string | null;
  updatedAt: string | null;
  testDetails: AiTestResult[] | null;
  onRescore: () => void;
  isScoring?: boolean;
  /** Set when this image can't be scored: shown instead of a score or buttons. */
  notScoredReason?: string;
}

const LEVEL_COLOR = { few: 'success', some: 'warning', many: 'error' } as const;

const getScoreColor = (score: number) => `${LEVEL_COLOR[scoreLevel(score)]}.main` as const;

const LEVEL_LABEL: Record<ScoreLevel, string> = {
  few: 'Low score',
  some: 'Mid-range score',
  many: 'High score',
};

/** What a score is worth. It is a heuristic, so no level says that an image is, or isn't, generated. */
const LEVEL_MEANING: Record<ScoreLevel, string> = {
  few: 'The tests found little that is typical of generated images. A generated image can score low too.',
  some: 'Real photographs often score here. The score is a hint and can’t tell you how the image was made.',
  many: 'The tests found patterns that are common in generated images. Resizing and missing metadata raise the score too, so this is a hint, not proof.',
};

const LEVEL_ICON = {
  few: CheckCircleOutlineIcon,
  some: WarningAmberIcon,
  many: ErrorOutlineIcon,
};

function TestStatusIcon({ score }: { score: number }) {
  const Icon = LEVEL_ICON[scoreLevel(score)];
  return <Icon sx={{ fontSize: 16, color: getScoreColor(score) }} />;
}

/** Background track for the circular gauge. */
function ScoreGaugeTrack() {
  return (
    <CircularProgress
      variant="determinate"
      value={100}
      size={64}
      thickness={5}
      sx={{
        color: 'action.hover',
        position: 'absolute',
        top: 0,
        left: 0,
      }}
    />
  );
}

function TestBreakdown({ tests }: { tests: AiTestResult[] }) {
  return (
    <Box sx={{ mt: 1.5 }}>
      <Typography variant="caption" sx={{ color: 'text.secondary', mb: 1, display: 'block' }}>
        Per-test breakdown (0% = typical of a photograph, 100% = typical of a generated image):
      </Typography>
      {tests.map((test) => (
        <Box key={test.key} sx={{ mb: 1.25 }}>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              mb: 0.25,
            }}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <TestStatusIcon score={test.score} />
              <Typography variant="caption" sx={{ fontWeight: 500 }}>
                {test.label}
              </Typography>
            </Box>
            <Typography
              variant="caption"
              sx={{ fontWeight: 600, color: getScoreColor(test.score) }}
            >
              {(test.score * 100).toFixed(0)}%
            </Typography>
          </Box>
          <LinearProgress
            variant="determinate"
            value={test.score * 100}
            color={LEVEL_COLOR[scoreLevel(test.score)]}
            sx={{
              height: 4,
              borderRadius: 2,
              backgroundColor: 'action.hover',
            }}
          />
          <Typography variant="caption" sx={{ color: 'text.secondary', fontSize: '0.65rem' }}>
            Weight: {(test.weight * 100).toFixed(0)}%
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

export default function AiScorePanel({
  score,
  engine,
  updatedAt,
  testDetails,
  onRescore,
  isScoring = false,
  notScoredReason,
}: AiScorePanelProps) {
  const [expanded, setExpanded] = useState(false);

  if (notScoredReason) {
    return (
      <Box>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>
          AI Detection Score
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {notScoredReason}
        </Typography>
      </Box>
    );
  }

  if (score == null) {
    return (
      <Box>
        <Typography variant="subtitle2" sx={{ mb: 1 }}>
          AI Detection Score
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
          This image has not been scored yet.
        </Typography>
        <Button
          size="small"
          variant="outlined"
          startIcon={isScoring ? <CircularProgress size={14} /> : <RefreshIcon />}
          onClick={onRescore}
          disabled={isScoring}
        >
          {isScoring ? 'Scoring...' : 'Score Now'}
        </Button>
      </Box>
    );
  }

  const color = getScoreColor(score);
  const level = scoreLevel(score);
  const label = LEVEL_LABEL[level];
  const { ScoreNote } = pageModule;
  const percentage = (score * 100).toFixed(1);
  const hasDetails = testDetails && testDetails.length > 0;

  return (
    <Box>
      <Typography variant="subtitle2" sx={{ mb: 1.5 }}>
        AI Detection Score
      </Typography>

      {/* Gauge display */}
      <Box
        sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 1.5 }}
        role="meter"
        aria-valuenow={score}
        aria-valuemin={0}
        aria-valuemax={1}
        aria-label={`AI detection score: ${percentage}% - ${label}`}
      >
        <Box sx={{ position: 'relative', display: 'inline-flex' }}>
          <ScoreGaugeTrack />
          <CircularProgress
            variant="determinate"
            value={score * 100}
            size={64}
            thickness={5}
            sx={{ color }}
          />
          <Box
            sx={{
              position: 'absolute',
              top: 0,
              left: 0,
              bottom: 0,
              right: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Typography variant="caption" sx={{ fontWeight: 700, color }}>
              {percentage}%
            </Typography>
          </Box>
        </Box>

        <Box>
          <Typography variant="body1" sx={{ fontWeight: 600, color }}>
            {label}
          </Typography>
          {engine && (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Engine: {engine}
            </Typography>
          )}
          {updatedAt && (
            <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
              Scored: {formatDateTime(updatedAt)}
            </Typography>
          )}
        </Box>
      </Box>

      {/* Description */}
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
        {LEVEL_MEANING[level]}
        {ScoreNote && (
          <>
            {' '}
            <ScoreNote score={score} />
          </>
        )}
      </Typography>

      {/* Per-test breakdown toggle */}
      {hasDetails && (
        <>
          <Button
            size="small"
            variant="text"
            onClick={() => setExpanded(!expanded)}
            endIcon={expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            sx={{ mb: 0.5, textTransform: 'none' }}
          >
            {expanded ? 'Hide' : 'Show'} test details ({testDetails.length} tests)
          </Button>
          <Collapse in={expanded}>
            <TestBreakdown tests={testDetails} />
          </Collapse>
        </>
      )}

      {/* Re-score button */}
      <Button
        size="small"
        variant="outlined"
        startIcon={isScoring ? <CircularProgress size={14} /> : <RefreshIcon />}
        onClick={onRescore}
        disabled={isScoring}
        sx={{ mt: 1 }}
      >
        {isScoring ? 'Scoring...' : 'Re-score'}
      </Button>
    </Box>
  );
}
