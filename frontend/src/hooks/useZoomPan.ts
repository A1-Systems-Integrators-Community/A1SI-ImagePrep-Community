// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useEffect, useRef, useState } from 'react';

interface Transform {
  scale: number;
  translateX: number;
  translateY: number;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 10;
/** One wheel notch, as a share of the current scale. */
const ZOOM_STEP = 0.1;

const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

/**
 * Canvas-based zoom/pan with wheel-to-zoom, pointer-drag pan,
 * and requestAnimationFrame rendering.
 */
export function useZoomPan() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const rafId = useRef<number>(0);
  const isDragging = useRef(false);
  const lastPointer = useRef({ x: 0, y: 0 });

  const [transform, setTransform] = useState<Transform>({
    scale: 1,
    translateX: 0,
    translateY: 0,
  });

  const render = useCallback(() => {
    const canvas = canvasRef.current;
    const img = imageRef.current;
    if (!canvas || !img) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { scale, translateX, translateY } = transform;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(translateX, translateY);
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  }, [transform]);

  // Render on every transform change via rAF
  useEffect(() => {
    rafId.current = requestAnimationFrame(render);
    return () => cancelAnimationFrame(rafId.current);
  }, [render]);

  const handleWheel = useCallback((e: WheelEvent) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    setTransform((prev) => {
      const direction = e.deltaY < 0 ? 1 : -1;
      const newScale = clampScale(prev.scale + direction * ZOOM_STEP * prev.scale);
      const scaleFactor = newScale / prev.scale;

      return {
        scale: newScale,
        translateX: mouseX - (mouseX - prev.translateX) * scaleFactor,
        translateY: mouseY - (mouseY - prev.translateY) * scaleFactor,
      };
    });
  }, []);

  const handlePointerDown = useCallback((e: PointerEvent) => {
    isDragging.current = true;
    lastPointer.current = { x: e.clientX, y: e.clientY };
    (e.target as HTMLElement)?.setPointerCapture(e.pointerId);
  }, []);

  const handlePointerMove = useCallback((e: PointerEvent) => {
    if (!isDragging.current) return;
    const dx = e.clientX - lastPointer.current.x;
    const dy = e.clientY - lastPointer.current.y;
    lastPointer.current = { x: e.clientX, y: e.clientY };

    setTransform((prev) => ({
      ...prev,
      translateX: prev.translateX + dx,
      translateY: prev.translateY + dy,
    }));
  }, []);

  const handlePointerUp = useCallback(() => {
    isDragging.current = false;
  }, []);

  // Attach canvas event listeners
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    canvas.addEventListener('wheel', handleWheel, { passive: false });
    canvas.addEventListener('pointerdown', handlePointerDown);
    canvas.addEventListener('pointermove', handlePointerMove);
    canvas.addEventListener('pointerup', handlePointerUp);
    canvas.addEventListener('pointerleave', handlePointerUp);

    return () => {
      canvas.removeEventListener('wheel', handleWheel);
      canvas.removeEventListener('pointerdown', handlePointerDown);
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerup', handlePointerUp);
      canvas.removeEventListener('pointerleave', handlePointerUp);
    };
  }, [handleWheel, handlePointerDown, handlePointerMove, handlePointerUp]);

  const loadImage = useCallback((src: string, onError?: () => void) => {
    const img = new Image();
    if (onError) img.onerror = () => onError();
    img.onload = () => {
      imageRef.current = img;
      const canvas = canvasRef.current;
      if (!canvas) return;

      // Fit image to canvas on load
      const scaleX = canvas.width / img.width;
      const scaleY = canvas.height / img.height;
      const fitScale = Math.min(scaleX, scaleY, 1);

      setTransform({
        scale: fitScale,
        translateX: (canvas.width - img.width * fitScale) / 2,
        translateY: (canvas.height - img.height * fitScale) / 2,
      });
    };
    img.src = src;
  }, []);

  const resetView = useCallback(() => {
    const img = imageRef.current;
    const canvas = canvasRef.current;
    if (!img || !canvas) return;

    const scaleX = canvas.width / img.width;
    const scaleY = canvas.height / img.height;
    const fitScale = Math.min(scaleX, scaleY, 1);

    setTransform({
      scale: fitScale,
      translateX: (canvas.width - img.width * fitScale) / 2,
      translateY: (canvas.height - img.height * fitScale) / 2,
    });
  }, []);

  const zoomIn = useCallback(() => {
    setTransform((prev) => ({
      ...prev,
      scale: clampScale(prev.scale * 1.25),
    }));
  }, []);

  const zoomOut = useCallback(() => {
    setTransform((prev) => ({
      ...prev,
      scale: clampScale(prev.scale / 1.25),
    }));
  }, []);

  return {
    canvasRef,
    transform,
    loadImage,
    resetView,
    zoomIn,
    zoomOut,
  };
}
