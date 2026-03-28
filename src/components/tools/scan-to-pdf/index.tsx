'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { Camera, RefreshCw, X, Download, AlertCircle, Plus, CameraOff } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { PDFDocument } from 'pdf-lib';
import { useTranslations } from 'next-intl';

export function ScanToPDFTool() {
  const t = useTranslations('tools.scanToPdf');
  
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [capturedPages, setCapturedPages] = useState<string[]>([]);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasCamera, setHasCamera] = useState<boolean | null>(null);

  const MAX_PAGES = 50;

  // Initialize camera
  const startCamera = useCallback(async () => {
    try {
      if (videoRef.current && videoRef.current.srcObject) {
         const oldStream = videoRef.current.srcObject as MediaStream;
         oldStream.getTracks().forEach(track => track.stop());
      }
      
      let newStream: MediaStream;
      
      try {
        // First try: Ideal high resolution with specific facing mode
        newStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: facingMode,
            width: { ideal: 1920 },
            height: { ideal: 1080 }
          }
        });
      } catch (err) {
        console.warn('Ideal camera constraints failed, trying fallback...', err);
        // Second try: Just the facing mode (let browser decide resolution)
        try {
          newStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: facingMode } }
          });
        } catch (err2) {
          console.warn('Facing mode constraint failed, trying basic video...', err2);
          // Third try: Any basic video camera available
          newStream = await navigator.mediaDevices.getUserMedia({
            video: true
          });
        }
      }
      
      setStream(newStream);
      
      if (videoRef.current) {
        videoRef.current.srcObject = newStream;
      }
      setHasCamera(true);
      setError(null);
    } catch (err: any) {
      console.error('Camera error:', err);
      
      let errorMessage = 'Unable to access camera. Please check your browser secure context (HTTPS) or permissions.';
      
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        errorMessage = 'Camera permission denied. Please allow camera access in your browser or device settings.';
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        errorMessage = 'No camera hardware detected on this device.';
        setHasCamera(false);
      } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
        errorMessage = 'Camera is already in use by another application or tab. Please close it and try again.';
      } else {
        // Fallback checks
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const cameras = devices.filter(device => device.kind === 'videoinput');
          if (cameras.length === 0) {
            errorMessage = 'No camera hardware detected on this device.';
            setHasCamera(false);
          } else if (err.message && err.message.toLowerCase().includes('permission')) {
            errorMessage = 'Camera permission denied. Please allow camera access to scan documents.';
          }
        } catch (e) {
          // Ignore enumerate errors
        }
      }
      
      setError(errorMessage);
    }
  }, [facingMode]);

  // Start camera on mount
  useEffect(() => {
    startCamera();
    return () => {
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
      }
    };
  }, [facingMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchCamera = () => {
    setFacingMode(prev => prev === 'environment' ? 'user' : 'environment');
  };

  const captureFrame = () => {
    if (capturedPages.length >= MAX_PAGES) {
      setError(`Maximum limit of ${MAX_PAGES} pages reached.`);
      return;
    }

    if (!videoRef.current || !canvasRef.current) return;

    const video = videoRef.current;
    const canvas = canvasRef.current;
    
    // Set canvas dimensions to match video stream
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    
    const context = canvas.getContext('2d');
    if (!context) return;
    
    try {
      // Draw the current video frame to the canvas
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      
      // Compress to standardized A4 ratio approx at 0.7 quality to save memory
      // Mobile 12MP photos will crash the browser quickly if kept raw
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
      setCapturedPages(prev => [...prev, dataUrl]);
    } catch (err) {
      console.error("Capture memory error:", err);
      setError("Memory low. Please save your scanned pages to PDF now to avoid losing data.");
    }
  };

  const removePage = (index: number) => {
    setCapturedPages(prev => prev.filter((_, i) => i !== index));
  };

  const generatePDF = async () => {
    if (capturedPages.length === 0) return;
    
    setIsProcessing(true);
    setError(null);

    try {
      const pdfDoc = await PDFDocument.create();
      
      for (const dataUrl of capturedPages) {
        // Strip the data URL prefix
        const base64Data = dataUrl.split(',')[1];
        const imageBytes = Uint8Array.from(atob(base64Data), c => c.charCodeAt(0));
        
        const image = await pdfDoc.embedJpg(imageBytes);
        
        // Scale down if image is massive (unlikely given our 1080p constraints, but safe)
        const maxWidth = 1000;
        let { width, height } = image;
        if (width > maxWidth) {
          const ratio = maxWidth / width;
          width = maxWidth;
          height = height * ratio;
        }

        const page = pdfDoc.addPage([width, height]);
        page.drawImage(image, {
          x: 0,
          y: 0,
          width,
          height,
        });
      }
      
      const pdfBytes = await pdfDoc.save();
      
      // Create and trigger download
      const blob = new Blob([pdfBytes as any], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `scanned-document-${new Date().getTime()}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      
      // Clear scans after successful generation to free memory
      setCapturedPages([]);
    } catch (err) {
      console.error("PDF generation error:", err);
      setError("Failed to generate PDF. Memory limits may have been exceeded.");
    } finally {
      setIsProcessing(false);
    }
  };

  if (hasCamera === false) {
    return (
      <Card className="p-8 text-center max-w-2xl mx-auto mt-8">
        <CameraOff className="w-16 h-16 mx-auto mb-4 text-[hsl(var(--color-muted-foreground))]" />
        <h2 className="text-xl font-bold mb-4">No Camera Found</h2>
        <p className="text-[hsl(var(--color-muted-foreground))] mb-6">
          Your device doesn't appear to have a camera, or permissions are blocked.
          Please use the Image to PDF tool instead to upload files manually.
        </p>
      </Card>
    );
  }

  return (
    <div className="max-w-4xl mx-auto mt-8 space-y-6">
      {error && (
        <div className="bg-red-500/10 border border-red-500 text-red-600 px-4 py-3 rounded-lg flex items-start gap-2">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <p>{error}</p>
        </div>
      )}

      <div className="grid md:grid-cols-[2fr_1fr] gap-6">
        {/* Camera Viewfinder */}
        <Card className="p-4 bg-[hsl(var(--color-background))] border-[hsl(var(--color-border))] flex flex-col relative overflow-hidden">
          <div className="relative aspect-[3/4] md:aspect-video bg-black rounded-lg overflow-hidden flex items-center justify-center">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="absolute w-full h-full object-cover"
            />
            {/* Hidden canvas for drawing frames safely */}
            <canvas ref={canvasRef} className="hidden" />
            
            {/* Simple viewfinder frame overlay */}
            <div className="absolute inset-4 border-2 border-white/30 rounded-lg pointer-events-none">
              <div className="absolute top-0 left-0 w-8 h-8 border-t-4 border-l-4 border-white rounded-tl" />
              <div className="absolute top-0 right-0 w-8 h-8 border-t-4 border-r-4 border-white rounded-tr" />
              <div className="absolute bottom-0 left-0 w-8 h-8 border-b-4 border-l-4 border-white rounded-bl" />
              <div className="absolute bottom-0 right-0 w-8 h-8 border-b-4 border-r-4 border-white rounded-br" />
            </div>
          </div>
          
          <div className="flex justify-between items-center mt-4">
            <Button
              variant="outline"
              onClick={switchCamera}
              className="h-12 w-12 rounded-full p-0 flex-shrink-0"
              title="Switch Camera"
            >
              <RefreshCw className="w-5 h-5" />
            </Button>
            
            <Button
              variant="primary"
              onClick={captureFrame}
              disabled={capturedPages.length >= MAX_PAGES || !!error}
              className="h-16 w-16 rounded-full p-0 flex-shrink-0 shadow-lg hover:scale-105 transition-transform"
              title="Capture Scan"
            >
              <Camera className="w-7 h-7" />
            </Button>
            
            <div className="h-12 w-12 flex-shrink-0" aria-hidden="true" />
          </div>
        </Card>

        {/* Captured Pages Gallery */}
        <Card className="p-4 flex flex-col h-full max-h-[600px] border-[hsl(var(--color-border))]">
          <div className="flex justify-between items-center mb-4 pb-4 border-b border-[hsl(var(--color-border))]">
            <h3 className="font-semibold flex items-center gap-2">
              <span className="bg-[hsl(var(--color-primary))] text-[hsl(var(--color-primary-foreground))] text-xs px-2 py-1 rounded-full">
                {capturedPages.length} / {MAX_PAGES}
              </span>
              Scanned Pages
            </h3>
          </div>
          
          <div className="flex-1 overflow-y-auto space-y-4 pr-2 custom-scrollbar">
            {capturedPages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-[hsl(var(--color-muted-foreground))] text-sm text-center px-4">
                <Camera className="w-12 h-12 mb-2 opacity-20" />
                <p>Point at a document and press the capture button.</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {capturedPages.map((pageDataUrl, index) => (
                  <div key={index} className="relative group rounded-md overflow-hidden bg-[hsl(var(--color-muted))] aspect-[3/4]">
                    <img 
                      src={pageDataUrl} 
                      alt={`Scanned page ${index + 1}`}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute top-0 w-full p-1 flex justify-between bg-gradient-to-b from-black/50 to-transparent">
                      <span className="text-white text-xs font-medium px-1 drop-shadow-md">
                        {index + 1}
                      </span>
                      <button
                        onClick={() => removePage(index)}
                        className="text-white hover:text-red-400 p-0.5 rounded-full bg-black/20 hover:bg-black/50 transition-colors"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          
          <div className="mt-4 pt-4 border-t border-[hsl(var(--color-border))]">
            <Button
              className="w-full h-12 text-sm md:text-base font-semibold"
              variant="primary"
              disabled={capturedPages.length === 0 || isProcessing}
              onClick={generatePDF}
            >
              {isProcessing ? (
                <>
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                  Generating PDF...
                </>
              ) : (
                <>
                  <Download className="mr-2 h-4 w-4" />
                  Save as PDF
                </>
              )}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}
