// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { Box, CircularProgress } from '@mui/material';
import Layout from './components/Layout';
import TransferPanel from './components/Library/TransferPanel';
import DragStrip from './components/Window/DragStrip';
import EngineNotice from './components/Window/EngineNotice';
import SessionGate from './components/SessionGate';
import { pageModule } from './modules';

// Lazy-loaded routes -- split into separate chunks.
const Batches = lazy(() => import('./pages/Batches'));
const BatchDetail = lazy(() => import('./pages/BatchDetail'));
const ImageView = lazy(() => import('./pages/ImageView'));
const Images = lazy(() => import('./pages/Images'));
const RecentlyDeleted = lazy(() => import('./pages/RecentlyDeleted'));

function PageLoader() {
  return (
    <Box
      sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '60vh' }}
    >
      <CircularProgress />
    </Box>
  );
}

export default function App() {
  return (
    <>
      {/* Every screen, the sign-in ones too, can move the window by its top edge */}
      <DragStrip />
      {/* A running import or export stays in view on every page, and behind the lock screen */}
      <TransferPanel />
      <EngineNotice />
      <Suspense fallback={<PageLoader />}>
        <Routes>
          {/* Everything sits behind the session gate */}
          <Route element={<SessionGate />}>
            <Route element={<Layout />}>
              {/* The app opens on the library */}
              <Route path="/" element={<Navigate to="/images" replace />} />
              <Route path="/batches" element={<Batches />} />
              <Route path="/batches/:id" element={<BatchDetail />} />
              <Route path="/images" element={<Images />} />
              <Route path="/images/:id" element={<ImageView />} />
              <Route path="/deleted" element={<RecentlyDeleted />} />
              {pageModule.routes?.map(({ path, element }) => (
                <Route key={path} path={path} element={element} />
              ))}
              <Route path="/batches/:batchId/images/:id" element={<ImageView />} />
            </Route>
          </Route>

          {/* Catch-all redirect */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </>
  );
}
