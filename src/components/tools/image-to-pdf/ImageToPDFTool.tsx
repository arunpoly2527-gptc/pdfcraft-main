'use client';

import React, { useState, useCallback, useRef, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { FileUploader } from '../FileUploader';
import { ProcessingProgress, ProcessingStatus } from '../ProcessingProgress';
import { DownloadButton } from '../DownloadButton';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { imagesToPDF, imagesToPDFBatch, PAGE_SIZES, type PageSizeType, type ImageToPDFOptions, type BatchExportResult } from '@/lib/pdf/processors/image-to-pdf';
import type { UploadedFile, ProcessOutput } from '@/types/pdf';
import { Camera, FolderOpen, RefreshCw, X, AlertCircle, ScanLine, FlipHorizontal, Crop } from 'lucide-react';

// ============================================================
//  OpenCV.js dynamic loader
// ============================================================
let cvReady = false;
let cvLoadPromise: Promise<void> | null = null;

function loadOpenCV(): Promise<void> {
  if (cvReady) return Promise.resolve();
  if (cvLoadPromise) return cvLoadPromise;
  cvLoadPromise = new Promise((resolve) => {
    if (typeof window === 'undefined') { resolve(); return; }
    // @ts-ignore
    if (window.cv && window.cv.Mat) { cvReady = true; resolve(); return; }

    const script = document.createElement('script');
    // Try jsDelivr CDN first (more reliable), fallback to official docs.opencv.org
    script.src = 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js';
    script.async = true;
    script.onload = () => {
      // @ts-ignore
      if (window.cv) {
        // @ts-ignore
        window.cv['onRuntimeInitialized'] = () => { cvReady = true; resolve(); };
        // @ts-ignore – sometimes already initialised
        if (window.cv.Mat) { cvReady = true; resolve(); }
      } else {
        resolve(); // continue even if cv not available
      }
    };
    script.onerror = () => resolve(); // degrade gracefully
    document.head.appendChild(script);
  });
  return cvLoadPromise;
}

// ============================================================
//  Helpers
// ============================================================
function generateId(): string {
  return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

/** Detect the largest quadrilateral contour in frame and return its 4 corner points (or null) */
function detectDocumentQuad(
  cv: any,
  src: any,
): { tl: [number, number]; tr: [number, number]; br: [number, number]; bl: [number, number] } | null {
  let gray: any, blurred: any, edges: any, contours: any, hierarchy: any;
  try {
    gray = new cv.Mat();
    blurred = new cv.Mat();
    edges = new cv.Mat();
    contours = new cv.MatVector();
    hierarchy = new cv.Mat();

    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(5, 5), 0);
    cv.Canny(blurred, edges, 30, 90);

    // Dilate edges for better continuity
    const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    cv.dilate(edges, edges, kernel);
    kernel.delete();

    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

    const imgArea = src.rows * src.cols;
    let bestQuad: number[][] | null = null;
    let bestArea = 0;

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const peri = cv.arcLength(cnt, true);
      const approx = new cv.Mat();
      cv.approxPolyDP(cnt, approx, 0.02 * peri, true);

      if (approx.rows === 4) {
        const area = cv.contourArea(approx);
        // Must be at least 15% of image and less than 99%
        if (area > imgArea * 0.15 && area < imgArea * 0.99 && area > bestArea) {
          bestArea = area;
          const pts: number[][] = [];
          for (let r = 0; r < 4; r++) {
            pts.push([approx.data32S[r * 2], approx.data32S[r * 2 + 1]]);
          }
          bestQuad = pts;
        }
      }
      approx.delete();
      cnt.delete();
    }

    if (!bestQuad) return null;

    // Order points: tl, tr, br, bl
    const sum = bestQuad.map(p => p[0] + p[1]);
    const diff = bestQuad.map(p => p[1] - p[0]);
    const tl = bestQuad[sum.indexOf(Math.min(...sum))];
    const br = bestQuad[sum.indexOf(Math.max(...sum))];
    const tr = bestQuad[diff.indexOf(Math.min(...diff))];
    const bl = bestQuad[diff.indexOf(Math.max(...diff))];

    return {
      tl: [tl[0], tl[1]],
      tr: [tr[0], tr[1]],
      br: [br[0], br[1]],
      bl: [bl[0], bl[1]],
    };
  } catch {
    return null;
  } finally {
    gray?.delete(); blurred?.delete(); edges?.delete();
    contours?.delete(); hierarchy?.delete();
  }
}

/** Warp perspective of a canvas to produce a flat, top-down document image */
function warpPerspective(
  cv: any,
  src: any,
  quad: { tl: [number, number]; tr: [number, number]; br: [number, number]; bl: [number, number] }
): HTMLCanvasElement {
  const { tl, tr, br, bl } = quad;
  const maxW = Math.max(
    Math.hypot(br[0] - bl[0], br[1] - bl[1]),
    Math.hypot(tr[0] - tl[0], tr[1] - tl[1])
  );
  const maxH = Math.max(
    Math.hypot(tr[0] - br[0], tr[1] - br[1]),
    Math.hypot(tl[0] - bl[0], tl[1] - bl[1])
  );
  const W = Math.round(maxW);
  const H = Math.round(maxH);

  const srcPoints = cv.matFromArray(4, 1, cv.CV_32FC2, [
    tl[0], tl[1], tr[0], tr[1], br[0], br[1], bl[0], bl[1]
  ]);
  const dstPoints = cv.matFromArray(4, 1, cv.CV_32FC2, [
    0, 0, W, 0, W, H, 0, H
  ]);

  const M = cv.getPerspectiveTransform(srcPoints, dstPoints);
  const warped = new cv.Mat();
  const dsize = new cv.Size(W, H);
  cv.warpPerspective(src, warped, M, dsize, cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar());

  const outputCanvas = document.createElement('canvas');
  outputCanvas.width = W;
  outputCanvas.height = H;
  cv.imshow(outputCanvas, warped);

  srcPoints.delete(); dstPoints.delete(); M.delete(); warped.delete();
  return outputCanvas;
}

// ============================================================
//  Types
// ============================================================
export interface ImageToPDFToolProps {
  className?: string;
  imageType?: string;
}

type CameraPhase = 'permission-gate' | 'loading' | 'active' | 'error';

// ============================================================
//  Main Component
// ============================================================
export function ImageToPDFTool({ className = '', imageType }: ImageToPDFToolProps) {
  const t = useTranslations('common');
  const tTools = useTranslations('tools');

  // ---- General state ----
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [status, setStatus] = useState<ProcessingStatus>('idle');
  const [progress, setProgress] = useState(0);
  const [progressMessage, setProgressMessage] = useState('');
  const [result, setResult] = useState<Blob | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ---- Input mode ----
  const [inputMode, setInputMode] = useState<'upload' | 'camera'>('upload');

  // ---- Camera state ----
  const MAX_SCAN_PAGES = 50;
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);       // hidden, used for capture
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null); // visible overlay for edge detection
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraPhase, setCameraPhase] = useState<CameraPhase>('permission-gate');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cvLoaded, setCvLoaded] = useState(false);
  const [flashActive, setFlashActive] = useState(false);

  // quad detected from frame processing
  const lastQuadRef = useRef<ReturnType<typeof detectDocumentQuad>>(null);
  const rafRef = useRef<number>(0);

  // ---- Load OpenCV.js once ----
  useEffect(() => {
    loadOpenCV().then(() => setCvLoaded(cvReady));
  }, []);

  // ---- Frame processing loop (edge detection + overlay drawing) ----
  const startFrameLoop = useCallback(() => {
    const loop = () => {
      const video = videoRef.current;
      const overlay = overlayCanvasRef.current;
      if (!video || !overlay || video.readyState < 2) {
        rafRef.current = requestAnimationFrame(loop);
        return;
      }
      const W = video.videoWidth;
      const H = video.videoHeight;
      if (W === 0 || H === 0) { rafRef.current = requestAnimationFrame(loop); return; }

      overlay.width = W;
      overlay.height = H;
      const ctx = overlay.getContext('2d')!;
      ctx.clearRect(0, 0, W, H);

      // @ts-ignore
      const cv = window.cv;
      if (cvLoaded && cv && cv.Mat) {
        try {
          const frameCvs = document.createElement('canvas');
          frameCvs.width = W; frameCvs.height = H;
          frameCvs.getContext('2d')!.drawImage(video, 0, 0, W, H);
          const src = cv.imread(frameCvs);
          const quad = detectDocumentQuad(cv, src);
          src.delete();
          lastQuadRef.current = quad;

          if (quad) {
            const { tl, tr, br, bl } = quad;
            ctx.beginPath();
            ctx.moveTo(tl[0], tl[1]);
            ctx.lineTo(tr[0], tr[1]);
            ctx.lineTo(br[0], br[1]);
            ctx.lineTo(bl[0], bl[1]);
            ctx.closePath();
            ctx.strokeStyle = '#22c55e';
            ctx.lineWidth = Math.max(2, W * 0.003);
            ctx.shadowColor = '#22c55e';
            ctx.shadowBlur = 6;
            ctx.stroke();

            // Corner dots
            [tl, tr, br, bl].forEach(([x, y]) => {
              ctx.beginPath();
              ctx.arc(x, y, Math.max(6, W * 0.008), 0, Math.PI * 2);
              ctx.fillStyle = '#22c55e';
              ctx.fill();
            });
          }
        } catch {
          // OpenCV not ready yet — skip frame
        }
      }

      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }, [cvLoaded]);

  // ---- Start camera (called after user grants permission) ----
  const startCamera = useCallback(async () => {
    setCameraError(null);
    setCameraPhase('loading');

    if (!window.isSecureContext) {
      setCameraError('Camera requires a secure connection (HTTPS). Please open this page over HTTPS or localhost.');
      setCameraPhase('error');
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Your browser does not support camera access. Try Chrome, Firefox, or Safari.');
      setCameraPhase('error');
      return;
    }

    try {
      // Stop any existing stream
      if (videoRef.current?.srcObject) {
        (videoRef.current.srcObject as MediaStream).getTracks().forEach(t => t.stop());
      }
      cameraStream?.getTracks().forEach(t => t.stop());

      let stream: MediaStream | null = null;
      // Try preferred facing mode
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode, width: { ideal: 1920 }, height: { ideal: 1080 } }
        });
      } catch {
        // Fall back to any camera
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: true });
        } catch (err2: any) {
          throw err2;
        }
      }

      setCameraStream(stream);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.onloadedmetadata = () => {
          videoRef.current?.play();
          startFrameLoop();
        };
      }
      setCameraPhase('active');
    } catch (err: any) {
      const name = err?.name ?? '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraError(
          'Camera access was denied. To fix this:\n'
          + '1. Click the camera/lock icon in your browser address bar.\n'
          + '2. Set Camera to "Allow".\n'
          + '3. Refresh the page and try again.'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setCameraError('No camera detected on this device.');
      } else if (name === 'NotReadableError') {
        setCameraError('Camera is already in use by another app or tab. Close it and retry.');
      } else if (name === 'OverconstrainedError') {
        setCameraError('The selected camera mode is not supported. Try switching cameras.');
      } else {
        setCameraError(`Camera error: ${err?.message || 'Unknown error'}`);
      }
      setCameraPhase('error');
    }
  }, [facingMode, cameraStream, startFrameLoop]);

  // ---- Switch camera facing mode ----
  const switchCamera = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    lastQuadRef.current = null;
    setFacingMode(m => m === 'environment' ? 'user' : 'environment');
    // restart via effect below
  }, []);

  // Restart camera when facingMode changes (only if already active)
  useEffect(() => {
    if (cameraPhase === 'active') {
      cancelAnimationFrame(rafRef.current);
      lastQuadRef.current = null;
      startCamera();
    }
  }, [facingMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cleanup on unmount / mode switch
  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      cameraStream?.getTracks().forEach(t => t.stop());
    };
  }, [cameraStream]);

  // When leaving camera mode, stop everything
  useEffect(() => {
    if (inputMode !== 'camera') {
      cancelAnimationFrame(rafRef.current);
      cameraStream?.getTracks().forEach(t => t.stop());
      setCameraStream(null);
      setCameraPhase('permission-gate');
      setCameraError(null);
    }
  }, [inputMode]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Capture frame ----
  const captureFrame = useCallback(() => {
    if (!videoRef.current || !canvasRef.current) return;
    if (files.length >= MAX_SCAN_PAGES) {
      setCameraError(`Maximum ${MAX_SCAN_PAGES} pages reached.`);
      return;
    }
    const video = videoRef.current;
    const canvas = canvasRef.current;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Flash effect
    setFlashActive(true);
    setTimeout(() => setFlashActive(false), 150);

    try {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      // @ts-ignore
      const cv = window.cv;
      const quad = lastQuadRef.current;

      if (cvLoaded && cv && cv.Mat && quad) {
        // Perspective warp for flat document crop
        try {
          const src = cv.imread(canvas);
          const warpedCanvas = warpPerspective(cv, src, quad);
          src.delete();
          warpedCanvas.toBlob((blob) => {
            if (!blob) return;
            const file = new File([blob], `scan-page-${Date.now()}.jpg`, { type: 'image/jpeg' });
            const uploaded: UploadedFile = {
              id: generateId(), file, status: 'pending',
              preview: URL.createObjectURL(blob),
            };
            setFiles(prev => [...prev, uploaded]);
            setError(null); setResult(null);
          }, 'image/jpeg', 0.92);
        } catch {
          // Fallback: no warp
          canvas.toBlob((blob) => {
            if (!blob) return;
            const file = new File([blob], `scan-page-${Date.now()}.jpg`, { type: 'image/jpeg' });
            setFiles(prev => [...prev, { id: generateId(), file, status: 'pending', preview: URL.createObjectURL(blob) }]);
            setError(null); setResult(null);
          }, 'image/jpeg', 0.92);
        }
      } else {
        // No quad / cv not ready — capture full frame
        canvas.toBlob((blob) => {
          if (!blob) return;
          const file = new File([blob], `scan-page-${Date.now()}.jpg`, { type: 'image/jpeg' });
          setFiles(prev => [...prev, { id: generateId(), file, status: 'pending', preview: URL.createObjectURL(blob) }]);
          setError(null); setResult(null);
        }, 'image/jpeg', 0.92);
      }
    } catch {
      setCameraError('Failed to capture frame. Please try again.');
    }
  }, [files.length, cvLoaded]);

  // ---- PDF options ----
  const [pageSize, setPageSize] = useState<PageSizeType>('A4');
  const [orientation, setOrientation] = useState<'portrait' | 'landscape' | 'auto'>('auto');
  const [margin, setMargin] = useState(36);
  const [centerImage, setCenterImage] = useState(true);
  const [scaleToFit, setScaleToFit] = useState(true);
  const [svgScale, setSvgScale] = useState(2);

  // ---- Batch mode ----
  const [batchMode, setBatchMode] = useState(false);
  const [imagesPerPdf, setImagesPerPdf] = useState(10);
  const [batchResult, setBatchResult] = useState<BatchExportResult | null>(null);

  // ---- Drag reorder ----
  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const cancelledRef = useRef(false);

  const getAcceptedTypes = useCallback(() => {
    if (imageType) {
      switch (imageType.toLowerCase()) {
        case 'jpg': case 'jpeg': return ['image/jpeg', '.jpg', '.jpeg'];
        case 'png': return ['image/png', '.png'];
        case 'webp': return ['image/webp', '.webp'];
        case 'bmp': return ['image/bmp', '.bmp'];
        case 'tiff': case 'tif': return ['image/tiff', '.tiff', '.tif'];
        case 'svg': return ['image/svg+xml', '.svg'];
        case 'heic': case 'heif': return ['image/heic', 'image/heif', '.heic', '.heif'];
        default: break;
      }
    }
    return [
      'image/jpeg', 'image/png', 'image/webp', 'image/bmp',
      'image/tiff', 'image/svg+xml', 'image/heic', 'image/heif',
      '.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tiff', '.tif', '.svg', '.heic', '.heif'
    ];
  }, [imageType]);

  const handleFilesSelected = useCallback((newFiles: File[]) => {
    const uploaded: UploadedFile[] = newFiles.map(file => ({
      id: generateId(), file, status: 'pending' as const,
      preview: URL.createObjectURL(file),
    }));
    setFiles(prev => [...prev, ...uploaded]);
    setError(null); setResult(null);
  }, []);

  const handleUploadError = useCallback((errorMessage: string) => { setError(errorMessage); }, []);

  const handleRemoveFile = useCallback((id: string) => {
    setFiles(prev => {
      const file = prev.find(f => f.id === id);
      if (file?.preview) URL.revokeObjectURL(file.preview);
      return prev.filter(f => f.id !== id);
    });
    setResult(null);
  }, []);

  const handleClearAll = useCallback(() => {
    files.forEach(f => { if (f.preview) URL.revokeObjectURL(f.preview); });
    setFiles([]); setResult(null); setBatchResult(null);
    setError(null); setStatus('idle'); setProgress(0);
  }, [files]);

  const handleDragStart = useCallback((index: number) => { setDraggedIndex(index); }, []);
  const handleDragOver = useCallback((e: React.DragEvent, index: number) => {
    e.preventDefault();
    if (draggedIndex !== null && draggedIndex !== index) setDragOverIndex(index);
  }, [draggedIndex]);
  const handleDragEnd = useCallback(() => {
    if (draggedIndex !== null && dragOverIndex !== null && draggedIndex !== dragOverIndex) {
      setFiles(prev => {
        const next = [...prev];
        const [d] = next.splice(draggedIndex, 1);
        next.splice(dragOverIndex, 0, d);
        return next;
      });
    }
    setDraggedIndex(null); setDragOverIndex(null);
  }, [draggedIndex, dragOverIndex]);

  const handleConvert = useCallback(async () => {
    if (files.length < 1) { setError('Please add at least 1 image file.'); return; }
    cancelledRef.current = false;
    setStatus('processing'); setProgress(0); setError(null);
    setResult(null); setBatchResult(null);

    const options: Partial<ImageToPDFOptions> = { pageSize, orientation, margin, centerImage, scaleToFit, svgScale };

    try {
      if (batchMode && files.length > imagesPerPdf) {
        const output = await imagesToPDFBatch(
          files.map(f => f.file), imagesPerPdf, options,
          (prog, message) => { if (!cancelledRef.current) { setProgress(prog); setProgressMessage(message || ''); } }
        );
        if (cancelledRef.current) { setStatus('idle'); return; }
        if (output.success && output.result) { setBatchResult(output.result); setStatus('complete'); }
        else { setError(output.error?.message || 'Failed to create batch PDFs.'); setStatus('error'); }
      } else {
        const output: ProcessOutput = await imagesToPDF(
          files.map(f => f.file), options,
          (prog, message) => { if (!cancelledRef.current) { setProgress(prog); setProgressMessage(message || ''); } }
        );
        if (cancelledRef.current) { setStatus('idle'); return; }
        if (output.success && output.result) { setResult(output.result as Blob); setStatus('complete'); }
        else { setError(output.error?.message || 'Failed to convert images to PDF.'); setStatus('error'); }
      }
    } catch (err) {
      if (!cancelledRef.current) {
        setError(err instanceof Error ? err.message : 'An unexpected error occurred.');
        setStatus('error');
      }
    }
  }, [files, pageSize, orientation, margin, centerImage, scaleToFit, svgScale, batchMode, imagesPerPdf]);

  const handleCancel = useCallback(() => { cancelledRef.current = true; setStatus('idle'); setProgress(0); }, []);
  const formatSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const isProcessing = status === 'processing' || status === 'uploading';
  const canConvert = files.length >= 1 && !isProcessing;

  // ============================================================
  //  Camera Section Render Helpers
  // ============================================================
  const renderPermissionGate = () => (
    <div className="flex flex-col items-center justify-center gap-5 py-14 text-center px-6">
      <div className="w-20 h-20 rounded-full bg-[hsl(var(--color-primary)/0.1)] flex items-center justify-center">
        <Camera className="w-10 h-10 text-[hsl(var(--color-primary))]" />
      </div>
      <div>
        <h3 className="text-lg font-semibold text-[hsl(var(--color-foreground))] mb-2">
          Camera Access Required
        </h3>
        <p className="text-sm text-[hsl(var(--color-muted-foreground))] max-w-xs">
          Point your camera at a document to automatically detect edges and create a crisp, cropped scan.
          Your camera feed stays on your device — nothing is uploaded.
        </p>
      </div>
      <Button variant="primary" size="lg" onClick={startCamera} className="gap-2">
        <Camera className="w-5 h-5" />
        Allow Camera Access
      </Button>
      {!window?.isSecureContext && (
        <p className="text-xs text-amber-600 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 max-w-xs">
          ⚠️ Camera requires HTTPS. If running locally, use <code>localhost</code>.
        </p>
      )}
    </div>
  );

  const renderCameraLoading = () => (
    <div className="flex flex-col items-center justify-center gap-4 py-14 text-center">
      <div className="w-12 h-12 rounded-full border-4 border-[hsl(var(--color-primary))] border-t-transparent animate-spin" />
      <p className="text-sm text-[hsl(var(--color-muted-foreground))]">Starting camera…</p>
    </div>
  );

  const renderCameraError = () => (
    <div className="flex flex-col items-center justify-center gap-4 py-10 text-center px-4">
      <AlertCircle className="w-10 h-10 text-red-500" />
      <div className="max-w-sm">
        <p className="text-sm font-medium text-red-600 mb-1">Camera Unavailable</p>
        <pre className="text-xs text-red-500 whitespace-pre-wrap text-left bg-red-50 border border-red-200 rounded-lg p-3">
          {cameraError}
        </pre>
      </div>
      <div className="flex gap-3">
        <Button variant="outline" size="sm" onClick={() => { setCameraPhase('permission-gate'); setCameraError(null); }}>
          Go Back
        </Button>
        <Button variant="primary" size="sm" onClick={startCamera}>
          <RefreshCw className="w-4 h-4 mr-1.5" /> Retry
        </Button>
      </div>
    </div>
  );

  const renderCameraActive = () => (
    <>
      {/* Viewfinder */}
      <div className="relative bg-black rounded-lg overflow-hidden" style={{ aspectRatio: '16/9' }}>
        <video
          ref={videoRef}
          autoPlay playsInline muted
          className="absolute inset-0 w-full h-full object-contain"
        />
        {/* Edge detection overlay */}
        <canvas
          ref={overlayCanvasRef}
          className="absolute inset-0 w-full h-full object-contain pointer-events-none"
          style={{ mixBlendMode: 'normal' }}
        />
        {/* Flash effect */}
        {flashActive && (
          <div className="absolute inset-0 bg-white/60 animate-ping pointer-events-none" style={{ animationDuration: '150ms', animationIterationCount: 1 }} />
        )}
        {/* Corner guides (always shown) */}
        <div className="absolute inset-4 pointer-events-none">
          <div className="absolute top-0 left-0 w-8 h-8 border-t-4 border-l-4 border-white/70 rounded-tl" />
          <div className="absolute top-0 right-0 w-8 h-8 border-t-4 border-r-4 border-white/70 rounded-tr" />
          <div className="absolute bottom-0 left-0 w-8 h-8 border-b-4 border-l-4 border-white/70 rounded-bl" />
          <div className="absolute bottom-0 right-0 w-8 h-8 border-b-4 border-r-4 border-white/70 rounded-br" />
        </div>
        {/* Status badge */}
        <div className="absolute top-3 left-3 flex items-center gap-1.5 bg-black/50 backdrop-blur-sm rounded-full px-2.5 py-1">
          <span className={`w-2 h-2 rounded-full ${cvLoaded ? 'bg-green-400' : 'bg-yellow-400'}`} />
          <span className="text-xs text-white font-medium">
            {cvLoaded ? 'Edge Detection ON' : 'Loading OpenCV…'}
          </span>
        </div>
      </div>

      {/* Camera controls */}
      <div className="flex items-center justify-between px-2 py-1">
        {/* Switch camera */}
        <button
          type="button"
          onClick={switchCamera}
          className="h-11 w-11 rounded-full border border-[hsl(var(--color-border))] bg-[hsl(var(--color-background))] flex items-center justify-center hover:bg-[hsl(var(--color-muted))] transition-colors"
          title="Switch Camera"
        >
          <FlipHorizontal className="w-5 h-5" />
        </button>

        {/* Capture button */}
        <button
          type="button"
          onClick={captureFrame}
          disabled={files.length >= MAX_SCAN_PAGES}
          className="h-18 w-18 rounded-full bg-[hsl(var(--color-primary))] text-[hsl(var(--color-primary-foreground))] flex items-center justify-center shadow-lg hover:scale-105 active:scale-95 transition-transform disabled:opacity-50 disabled:cursor-not-allowed"
          style={{ width: 72, height: 72 }}
          title="Capture"
        >
          <Camera className="w-8 h-8" />
        </button>

        {/* Hint */}
        <div className="w-11 flex flex-col items-center text-center">
          <Crop className="w-4 h-4 text-[hsl(var(--color-muted-foreground))]" />
          <span className="text-[10px] text-[hsl(var(--color-muted-foreground))] mt-0.5 leading-tight">Auto<br/>Crop</span>
        </div>
      </div>
    </>
  );

  // ============================================================
  //  Full Render
  // ============================================================
  return (
    <div className={`space-y-6 ${className}`.trim()}>
      {/* Hidden capture canvas */}
      <canvas ref={canvasRef} className="hidden" />

      {/* Mode Tabs */}
      <div className="flex rounded-lg border border-[hsl(var(--color-border))] overflow-hidden w-fit">
        <button
          type="button"
          onClick={() => { setInputMode('upload'); setCameraError(null); }}
          className={`flex items-center gap-2 px-5 py-2.5 text-sm font-medium transition-colors ${
            inputMode === 'upload'
              ? 'bg-[hsl(var(--color-primary))] text-[hsl(var(--color-primary-foreground))]'
              : 'bg-[hsl(var(--color-background))] text-[hsl(var(--color-muted-foreground))] hover:text-[hsl(var(--color-foreground))]'
          }`}
        >
          <FolderOpen className="w-4 h-4" />
          Open File
        </button>
        <button
          type="button"
          onClick={() => { setInputMode('camera'); setCameraError(null); }}
          className={`flex items-center gap-2 px-5 py-2.5 text-sm font-medium transition-colors border-l border-[hsl(var(--color-border))] ${
            inputMode === 'camera'
              ? 'bg-[hsl(var(--color-primary))] text-[hsl(var(--color-primary-foreground))]'
              : 'bg-[hsl(var(--color-background))] text-[hsl(var(--color-muted-foreground))] hover:text-[hsl(var(--color-foreground))]'
          }`}
        >
          <Camera className="w-4 h-4" />
          Scan with Camera
        </button>
      </div>

      {/* Upload Mode */}
      {inputMode === 'upload' && (
        <FileUploader
          accept={getAcceptedTypes()}
          multiple
          maxFiles={100}
          onFilesSelected={handleFilesSelected}
          onError={handleUploadError}
          disabled={isProcessing}
          label={tTools('imageToPdf.uploadLabel') || 'Upload Images'}
          description={tTools('imageToPdf.uploadDescription') || 'Drag and drop images here, or click to browse. Supports JPG, PNG, WebP, BMP, TIFF, SVG, HEIC.'}
        />
      )}

      {/* Camera Mode */}
      {inputMode === 'camera' && (
        <div className="grid md:grid-cols-[2fr_1fr] gap-4">
          {/* Viewfinder Card */}
          <Card className="p-3 flex flex-col gap-3 border-[hsl(var(--color-border))]">
            {cameraPhase === 'permission-gate' && renderPermissionGate()}
            {cameraPhase === 'loading' && renderCameraLoading()}
            {cameraPhase === 'error' && renderCameraError()}
            {cameraPhase === 'active' && renderCameraActive()}
          </Card>

          {/* Scanned thumbnails */}
          <Card className="p-3 flex flex-col border-[hsl(var(--color-border))]">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-[hsl(var(--color-muted-foreground))]">Scanned Pages</span>
              <span className="text-xs bg-[hsl(var(--color-primary))] text-[hsl(var(--color-primary-foreground))] rounded-full px-2 py-0.5">
                {files.length} / {MAX_SCAN_PAGES}
              </span>
            </div>
            <div className="flex-1 overflow-y-auto">
              {files.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-[hsl(var(--color-muted-foreground))] text-xs text-center py-8">
                  <ScanLine className="w-8 h-8 opacity-20" />
                  <span>No pages yet</span>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {files.map((f, i) => (
                    <div key={f.id} className="relative aspect-[3/4] rounded overflow-hidden bg-[hsl(var(--color-muted))]">
                      {f.preview && <img src={f.preview} alt={`Page ${i + 1}`} className="w-full h-full object-cover" />}
                      <span className="absolute top-1 left-1 text-[10px] bg-black/50 text-white rounded px-1">{i + 1}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveFile(f.id)}
                        className="absolute top-1 right-1 bg-black/50 text-white rounded-full p-0.5 hover:bg-red-500/80 transition-colors"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>
        </div>
      )}

      {/* Error Message */}
      {error && (
        <div className="p-4 rounded-[var(--radius-md)] bg-red-50 border border-red-200 text-red-700" role="alert">
          <p className="text-sm">{error}</p>
        </div>
      )}

      {/* Image List (upload mode) */}
      {files.length > 0 && inputMode === 'upload' && (
        <Card variant="outlined" size="lg">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-medium text-[hsl(var(--color-foreground))]">
              {tTools('imageToPdf.imagesTitle') || 'Images'} ({files.length})
            </h3>
            <Button variant="ghost" size="sm" onClick={handleClearAll} disabled={isProcessing}>
              {t('buttons.clearAll') || 'Clear All'}
            </Button>
          </div>
          <p className="text-sm text-[hsl(var(--color-muted-foreground))] mb-4">
            {tTools('imageToPdf.reorderHint') || 'Drag and drop to reorder images.'}
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {files.map((file, index) => (
              <div
                key={file.id}
                draggable={!isProcessing}
                onDragStart={() => handleDragStart(index)}
                onDragOver={(e) => handleDragOver(e, index)}
                onDragEnd={handleDragEnd}
                className={`
                  relative group rounded-[var(--radius-md)] border overflow-hidden transition-all duration-200
                  ${draggedIndex === index ? 'opacity-50 border-dashed' : ''}
                  ${dragOverIndex === index ? 'border-[hsl(var(--color-primary))] ring-2 ring-[hsl(var(--color-primary)/0.2)]' : 'border-[hsl(var(--color-border))]'}
                  ${!isProcessing ? 'cursor-grab hover:border-[hsl(var(--color-primary)/0.5)]' : ''}
                `}
              >
                <div className="aspect-square bg-[hsl(var(--color-muted)/0.3)]">
                  {file.preview && (
                    <img src={file.preview} alt={file.file.name} className="w-full h-full object-cover" />
                  )}
                </div>
                <span className="absolute top-2 left-2 w-6 h-6 rounded-full bg-[hsl(var(--color-primary))] text-[hsl(var(--color-primary-foreground))] text-xs font-medium flex items-center justify-center">
                  {index + 1}
                </span>
                <button
                  type="button"
                  onClick={() => handleRemoveFile(file.id)}
                  disabled={isProcessing}
                  className="absolute top-2 right-2 p-1 rounded-full bg-black/50 text-white opacity-0 group-hover:opacity-100 transition-opacity disabled:opacity-30"
                  aria-label={`Remove ${file.file.name}`}
                >
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </button>
                <div className="p-2 bg-white">
                  <p className="text-xs font-medium text-[hsl(var(--color-foreground))] truncate">{file.file.name}</p>
                  <p className="text-xs text-[hsl(var(--color-muted-foreground))]">{formatSize(file.file.size)}</p>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Options Panel */}
      {files.length >= 1 && (
        <Card variant="outlined">
          <h3 className="text-lg font-medium text-[hsl(var(--color-foreground))] mb-4">
            {tTools('imageToPdf.optionsTitle') || 'PDF Options'}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-sm font-medium text-[hsl(var(--color-foreground))] mb-2">
                {tTools('imageToPdf.pageSize') || 'Page Size'}
              </label>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(e.target.value as PageSizeType)}
                disabled={isProcessing}
                className="w-full px-3 py-2 rounded-[var(--radius-md)] border border-[hsl(var(--color-border))] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--color-primary))]"
              >
                <option value="A4">A4</option>
                <option value="LETTER">Letter</option>
                <option value="LEGAL">Legal</option>
                <option value="A3">A3</option>
                <option value="A5">A5</option>
                <option value="FIT">Fit to Image</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-[hsl(var(--color-foreground))] mb-2">
                {tTools('imageToPdf.orientation') || 'Orientation'}
              </label>
              <select
                value={orientation}
                onChange={(e) => setOrientation(e.target.value as 'portrait' | 'landscape' | 'auto')}
                disabled={isProcessing}
                className="w-full px-3 py-2 rounded-[var(--radius-md)] border border-[hsl(var(--color-border))] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--color-primary))]"
              >
                <option value="auto">{tTools('imageToPdf.orientationAuto') || 'Auto (match image)'}</option>
                <option value="portrait">{tTools('imageToPdf.orientationPortrait') || 'Portrait'}</option>
                <option value="landscape">{tTools('imageToPdf.orientationLandscape') || 'Landscape'}</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-[hsl(var(--color-foreground))] mb-2">
                {tTools('imageToPdf.margin') || 'Margin'}
              </label>
              <select
                value={margin}
                onChange={(e) => setMargin(Number(e.target.value))}
                disabled={isProcessing}
                className="w-full px-3 py-2 rounded-[var(--radius-md)] border border-[hsl(var(--color-border))] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--color-primary))]"
              >
                <option value="0">{tTools('imageToPdf.marginNone') || 'None'}</option>
                <option value="18">{tTools('imageToPdf.marginSmall') || 'Small (0.25")'}</option>
                <option value="36">{tTools('imageToPdf.marginMedium') || 'Medium (0.5")'}</option>
                <option value="72">{tTools('imageToPdf.marginLarge') || 'Large (1")'}</option>
              </select>
            </div>
          </div>

          <div className="mt-4 space-y-3">
            <label className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" checked={centerImage} onChange={(e) => setCenterImage(e.target.checked)}
                disabled={isProcessing} className="w-4 h-4 rounded border-[hsl(var(--color-border))] text-[hsl(var(--color-primary))] focus:ring-[hsl(var(--color-primary))]" />
              <span className="text-sm text-[hsl(var(--color-foreground))]">
                {tTools('imageToPdf.centerImage') || 'Center images on page'}
              </span>
            </label>
            <label className="flex items-center gap-3 cursor-pointer">
              <input type="checkbox" checked={scaleToFit} onChange={(e) => setScaleToFit(e.target.checked)}
                disabled={isProcessing} className="w-4 h-4 rounded border-[hsl(var(--color-border))] text-[hsl(var(--color-primary))] focus:ring-[hsl(var(--color-primary))]" />
              <span className="text-sm text-[hsl(var(--color-foreground))]">
                {tTools('imageToPdf.scaleToFit') || 'Scale images to fit page'}
              </span>
            </label>
          </div>

          {files.length > 1 && (
            <div className="mt-4 pt-4 border-t border-[hsl(var(--color-border))]">
              <label className="flex items-center gap-3 cursor-pointer mb-3">
                <input type="checkbox" checked={batchMode} onChange={(e) => setBatchMode(e.target.checked)}
                  disabled={isProcessing} className="w-4 h-4 rounded border-[hsl(var(--color-border))] text-[hsl(var(--color-primary))] focus:ring-[hsl(var(--color-primary))]" />
                <span className="text-sm font-medium text-[hsl(var(--color-foreground))]">
                  {tTools('imageToPdf.batchMode') || 'Split into multiple PDFs'}
                </span>
              </label>
              {batchMode && (
                <div className="ml-7 space-y-2">
                  <label className="block text-sm text-[hsl(var(--color-foreground))]">
                    {tTools('imageToPdf.imagesPerPdf') || 'Images per PDF'}
                  </label>
                  <input type="number" min="1" max={files.length} value={imagesPerPdf}
                    onChange={(e) => setImagesPerPdf(Math.max(1, Math.min(files.length, parseInt(e.target.value) || 1)))}
                    disabled={isProcessing}
                    className="w-24 px-3 py-2 rounded-[var(--radius-md)] border border-[hsl(var(--color-border))] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--color-primary))]" />
                  <p className="text-xs text-[hsl(var(--color-muted-foreground))]">
                    Will create {Math.ceil(files.length / imagesPerPdf)} PDF file(s), packaged as a ZIP archive.
                  </p>
                </div>
              )}
            </div>
          )}

          {(imageType === 'svg' || files.some(f => f.file.name.toLowerCase().endsWith('.svg') || f.file.type === 'image/svg+xml')) && (
            <div className="mt-4 pt-4 border-t border-[hsl(var(--color-border))]">
              <label className="block text-sm font-medium text-[hsl(var(--color-foreground))] mb-2">
                {tTools('imageToPdf.svgQuality') || 'SVG Export Quality'}
              </label>
              <select value={svgScale} onChange={(e) => setSvgScale(Number(e.target.value))}
                disabled={isProcessing}
                className="w-full sm:w-auto px-3 py-2 rounded-[var(--radius-md)] border border-[hsl(var(--color-border))] bg-white text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--color-primary))]">
                <option value="1">Low (1x)</option>
                <option value="2">Medium (2x)</option>
                <option value="3">High (3x)</option>
                <option value="4">Very High (4x)</option>
              </select>
            </div>
          )}
        </Card>
      )}

      {/* Processing Progress */}
      {isProcessing && (
        <ProcessingProgress progress={progress} status={status} message={progressMessage} onCancel={handleCancel} showPercentage />
      )}

      {/* Action Buttons */}
      <div className="flex flex-wrap items-center gap-4">
        <Button variant="primary" size="lg" onClick={handleConvert} disabled={!canConvert} loading={isProcessing}>
          {isProcessing ? (t('status.processing') || 'Processing…') : (tTools('imageToPdf.convertButton') || 'Convert to PDF')}
        </Button>
        {result && (
          <DownloadButton
            file={result}
            filename={files.length === 1 ? `${files[0].file.name.replace(/\.[^/.]+$/, '')}.pdf` : `images_${files.length}_pages.pdf`}
            variant="secondary" size="lg" showFileSize
          />
        )}
        {batchResult && (
          <DownloadButton
            file={batchResult.zipBlob}
            filename={`images_${batchResult.pdfCount}_pdfs.zip`}
            variant="secondary" size="lg" showFileSize
          />
        )}
      </div>

      {status === 'complete' && result && (
        <div className="p-4 rounded-[var(--radius-md)] bg-green-50 border border-green-200 text-green-700" role="status">
          <p className="text-sm font-medium">
            {tTools('imageToPdf.successMessage') || 'Images converted to PDF successfully! Click the download button to save your file.'}
          </p>
        </div>
      )}
      {status === 'complete' && batchResult && (
        <div className="p-4 rounded-[var(--radius-md)] bg-green-50 border border-green-200 text-green-700" role="status">
          <p className="text-sm font-medium">
            Successfully created {batchResult.pdfCount} PDF files from {batchResult.imageCount} images!
          </p>
        </div>
      )}
    </div>
  );
}

export default ImageToPDFTool;
