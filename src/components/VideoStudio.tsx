import React, { useRef, useState, useEffect, useCallback } from 'react';
import {
  HSVSettings,
  HoopZone,
  Point,
  ShotTrajectory,
  ShotHistoryEntry,
  ViewMode,
  BallDetection,
} from '../types/tracker';
import {
  generateHsvMask,
  detectBasketballInMask,
  computeTrajectoryTelemetry,
  fitParabola,
  calibrateBallHsvAtPoint,
} from '../utils/cvEngine';
import confetti from 'canvas-confetti';
import {
  Play,
  Pause,
  RotateCcw,
  SkipBack,
  SkipForward,
  Upload,
  Camera,
  X,
  FileVideo,
  CheckCircle2,
  AlertCircle,
  Crosshair,
  VideoOff,
  Pipette,
} from 'lucide-react';

interface VideoStudioProps {
  settings: HSVSettings;
  setSettings: React.Dispatch<React.SetStateAction<HSVSettings>>;
  hoopZone: HoopZone;
  setHoopZone: React.Dispatch<React.SetStateAction<HoopZone>>;
  telemetry: ShotTrajectory;
  setTelemetry: React.Dispatch<React.SetStateAction<ShotTrajectory>>;
  isCalibratingHoop: boolean;
  setIsCalibratingHoop: (val: boolean) => void;
  isCalibratingBall: boolean;
  setIsCalibratingBall: (val: boolean) => void;
  onBallCalibrated?: (rgbCss: string) => void;
  isUploadModalOpen: boolean;
  setIsUploadModalOpen: (open: boolean) => void;
  webcamToggleSignal?: number;
  onWebcamActiveChange?: (active: boolean) => void;
  onRecordShot?: (entry: Omit<ShotHistoryEntry, 'id' | 'shotNumber' | 'timestamp'>) => void;
}

export const VideoStudio: React.FC<VideoStudioProps> = ({
  settings,
  setSettings,
  hoopZone,
  setHoopZone,
  telemetry,
  setTelemetry,
  isCalibratingHoop,
  setIsCalibratingHoop,
  isCalibratingBall,
  setIsCalibratingBall,
  onBallCalibrated,
  isUploadModalOpen,
  setIsUploadModalOpen,
  webcamToggleSignal,
  onWebcamActiveChange,
  onRecordShot,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // High-frequency mutable refs for 60fps CV loop without RAF teardown
  const trackedPointsRef = useRef<Point[]>([]);
  const lastDetectionRef = useRef<BallDetection | null>(null);
  const liveStartTimeRef = useRef<number>(0);
  const lastOutcomeRef = useRef<string>('ready');
  const recordedShotTimesRef = useRef<number[]>([]);
  const recordedCurrentShotRef = useRef<boolean>(false);
  const lastSettledTimeRef = useRef<number>(0);
  const latestTelemetryRef = useRef<ShotTrajectory | null>(null);
  const uploadedFileRef = useRef<{ name: string; size: string } | null>(null);
  const postShotBufferRef = useRef<Point[]>([]);
  const lastRawPointRef = useRef<Point | null>(null);
  const rimDragStartRef = useRef<{ x: number; y: number } | null>(null);
  const didRimDragRef = useRef<boolean>(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(3);
  const [viewMode, setViewMode] = useState<ViewMode>('annotated');
  const [isWebcamActive, setIsWebcamActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const [uploadedFile, setUploadedFile] = useState<{ name: string; size: string } | null>(null);
  const [uploadedShotCount, setUploadedShotCount] = useState<number>(0);
  const [isDragging, setIsDragging] = useState(false);
  const [procSize, setProcSize] = useState<{ width: number; height: number }>({
    width: 720,
    height: 480,
  });

  // Notify parent when live camera status changes
  useEffect(() => {
    onWebcamActiveChange?.(isWebcamActive);
  }, [isWebcamActive, onWebcamActiveChange]);

  // Cleanup any active webcam stream on unmount
  useEffect(() => {
    return () => {
      if (videoRef.current?.srcObject) {
        const stream = videoRef.current.srcObject as MediaStream;
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const clearPointsAndTelemetry = useCallback(() => {
    trackedPointsRef.current = [];
    lastDetectionRef.current = null;
    lastOutcomeRef.current = 'ready';
    recordedCurrentShotRef.current = false;
    lastSettledTimeRef.current = 0;
    latestTelemetryRef.current = null;
    postShotBufferRef.current = [];
    lastRawPointRef.current = null;
    setTelemetry({
      points: [],
      releasePoint: null,
      apexPoint: null,
      rimEntry: null,
      parabolaCoeffs: null,
      releaseAngleDeg: 0,
      apexHeightPx: 0,
      entryAngleDeg: 0,
      shotVelocityMph: 0,
      durationSec: 0,
      outcome: 'ready',
    });
  }, [setTelemetry]);

  const isValidShotArc = useCallback(
    (tel: ShotTrajectory): boolean => {
      if (tel.points.length < 6) return false;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of tel.points) {
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      // Require meaningful vertical arc (at least 35px) and elevation near or above rim neighborhood
      const verticalSpan = maxY - minY;
      return verticalSpan >= 35 && minY <= hoopZone.rimY + 140;
    },
    [hoopZone.rimY]
  );

  const recordShotIfNeeded = useCallback(
    (telToRecord: ShotTrajectory, finalizeUnsettledOutcome: boolean = false) => {
      if (!onRecordShot) return;
      const activeFile = uploadedFileRef.current;
      const isLive = isWebcamActive;
      if (!activeFile && !isLive) return;
      if (!isValidShotArc(telToRecord)) return;

      const shotTime = telToRecord.points[0]?.t ?? 0;
      if (activeFile) {
        const alreadyLogged = recordedShotTimesRef.current.some(
          (t) => Math.abs(t - shotTime) < 0.5
        );
        if (alreadyLogged) {
          recordedCurrentShotRef.current = true;
          return;
        }
      }

      const resolvedOutcome: ShotHistoryEntry['outcome'] =
        finalizeUnsettledOutcome &&
        (telToRecord.outcome === 'ready' || telToRecord.outcome === 'in_flight')
          ? 'miss'
          : telToRecord.outcome;

      onRecordShot({
        sourceType: activeFile ? 'upload' : 'live_cam',
        sourceLabel: activeFile ? activeFile.name : 'Live Camera',
        outcome: resolvedOutcome,
        releaseAngleDeg: telToRecord.releaseAngleDeg,
        shotVelocityMph: telToRecord.shotVelocityMph,
        entryAngleDeg: telToRecord.entryAngleDeg,
        durationSec: telToRecord.durationSec,
      });

      recordedShotTimesRef.current.push(shotTime);
      setUploadedShotCount(recordedShotTimesRef.current.length);
      recordedCurrentShotRef.current = true;
    },
    [isValidShotArc, isWebcamActive, onRecordShot]
  );

  const clearActiveSource = useCallback(() => {
    if (videoRef.current) {
      videoRef.current.pause();
      if (videoRef.current.srcObject) {
        const stream = videoRef.current.srcObject as MediaStream;
        stream.getTracks().forEach((track) => track.stop());
        videoRef.current.srcObject = null;
      }
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }
    if (videoSrc) {
      URL.revokeObjectURL(videoSrc);
    }
    setVideoSrc(null);
    uploadedFileRef.current = null;
    setUploadedFile(null);
    setUploadedShotCount(0);
    recordedShotTimesRef.current = [];
    setIsWebcamActive(false);
    setCameraError(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(3);
    clearPointsAndTelemetry();
  }, [clearPointsAndTelemetry, videoSrc]);

  /**
   * Draw current overlay graphics (hoop rim, backboard, parabola, ribbon, ball box)
   * onto overlayCanvas using current state & refs.
   */
  const drawOverlayGraphics = useCallback(
    (
      overCtx: CanvasRenderingContext2D,
      width: number,
      height: number,
      points: Point[],
      detection: BallDetection | null,
      activeHoop: HoopZone,
      relAngleDeg: number
    ) => {
      overCtx.clearRect(0, 0, width, height);

      // 1. Draw Backboard box if auto-located
      if (activeHoop.backboardBox) {
        const bb = activeHoop.backboardBox;
        overCtx.save();
        overCtx.strokeStyle = 'rgba(148, 163, 184, 0.7)';
        overCtx.lineWidth = 1.5;
        overCtx.setLineDash([4, 3]);
        overCtx.strokeRect(bb.x, bb.y, bb.width, bb.height);
        overCtx.setLineDash([]);
        overCtx.restore();
      }

      // 2. Draw Hoop Capture Zone & Rim Target Line
      overCtx.save();
      overCtx.strokeStyle = isCalibratingHoop ? '#f59e0b' : 'rgba(249, 115, 22, 0.9)';
      overCtx.lineWidth = isCalibratingHoop ? 3 : 2;
      overCtx.setLineDash([5, 4]);
      overCtx.strokeRect(activeHoop.x, activeHoop.y, activeHoop.width, activeHoop.height);
      overCtx.setLineDash([]);

      // Rim Line
      overCtx.strokeStyle = '#ef4444';
      overCtx.lineWidth = 4;
      overCtx.beginPath();
      overCtx.moveTo(activeHoop.x, activeHoop.rimY);
      overCtx.lineTo(activeHoop.x + activeHoop.width, activeHoop.rimY);
      overCtx.stroke();

      // Rim endpoint ticks
      overCtx.fillStyle = '#fbbf24';
      overCtx.beginPath();
      overCtx.arc(activeHoop.x, activeHoop.rimY, 3, 0, Math.PI * 2);
      overCtx.arc(activeHoop.x + activeHoop.width, activeHoop.rimY, 3, 0, Math.PI * 2);
      overCtx.fill();

      // Label with readable backing
      const labelText = isCalibratingHoop ? 'CLICK RIM CENTER' : 'HOOP TARGET RIM';
      overCtx.font = 'bold 10px JetBrains Mono';
      const labelW = overCtx.measureText(labelText).width + 10;
      const labelY = Math.max(14, activeHoop.y - 4);
      overCtx.fillStyle = 'rgba(2, 6, 23, 0.8)';
      overCtx.fillRect(activeHoop.x, labelY - 11, labelW, 14);
      overCtx.fillStyle = isCalibratingHoop ? '#fbbf24' : '#ffffff';
      overCtx.fillText(labelText, activeHoop.x + 5, labelY - 1);
      overCtx.restore();

      // 3. Draw Parabolic Fitted Arc Curve
      const parabola = fitParabola(points);
      if (parabola && points.length >= 4) {
        overCtx.save();
        overCtx.strokeStyle = 'rgba(234, 179, 8, 0.8)';
        overCtx.lineWidth = 2;
        overCtx.setLineDash([4, 4]);
        overCtx.beginPath();

        const minPxX = Math.min(...points.map((p) => p.x), activeHoop.x);
        const maxPxX = Math.max(...points.map((p) => p.x), activeHoop.x + activeHoop.width);
        const startX = Math.max(0, minPxX - 30);
        const endX = Math.min(width, maxPxX + 30);

        let first = true;
        for (let px = startX; px <= endX; px += 4) {
          const py = parabola.a * px * px + parabola.b * px + parabola.c;
          if (py >= 0 && py <= height) {
            if (first) {
              overCtx.moveTo(px, py);
              first = false;
            } else {
              overCtx.lineTo(px, py);
            }
          }
        }
        overCtx.stroke();
        overCtx.restore();
      }

      // 4. Draw Trajectory Ribbon Trail
      if (points.length > 1) {
        overCtx.save();
        for (let i = 1; i < points.length; i++) {
          const pPrev = points[i - 1];
          const pCurr = points[i];

          const alpha = Math.min(1.0, 0.25 + (i / points.length) * 0.75);
          const grad = overCtx.createLinearGradient(pPrev.x, pPrev.y, pCurr.x, pCurr.y);
          grad.addColorStop(0, `rgba(249, 115, 22, ${alpha})`);
          grad.addColorStop(1, `rgba(34, 197, 94, ${alpha})`);

          overCtx.strokeStyle = grad;
          overCtx.lineWidth = 3 + (i / points.length) * 3;
          overCtx.beginPath();
          overCtx.moveTo(pPrev.x, pPrev.y);
          overCtx.lineTo(pCurr.x, pCurr.y);
          overCtx.stroke();
        }

        const rel = points[0];
        overCtx.fillStyle = '#38bdf8';
        overCtx.beginPath();
        overCtx.arc(rel.x, rel.y, 6, 0, Math.PI * 2);
        overCtx.fill();
        overCtx.font = 'bold 10px JetBrains Mono';
        overCtx.fillText(`RELEASE (${relAngleDeg}°)`, Math.max(4, rel.x - 30), Math.min(height - 6, rel.y + 18));

        let apex = points[0];
        for (const p of points) {
          if (p.y < apex.y) apex = p;
        }
        overCtx.fillStyle = '#fbbf24';
        overCtx.beginPath();
        overCtx.arc(apex.x, apex.y, 7, 0, Math.PI * 2);
        overCtx.fill();
        overCtx.strokeStyle = '#000000';
        overCtx.lineWidth = 1.5;
        overCtx.stroke();
        overCtx.fillText('APEX PEAK', Math.max(4, apex.x - 25), Math.max(12, apex.y - 12));
        overCtx.restore();
      }

      // 5. Draw Detection Bounding Box on Current Ball
      if (detection) {
        overCtx.save();
        overCtx.strokeStyle = '#22c55e';
        overCtx.lineWidth = 2.5;
        overCtx.strokeRect(
          detection.box.x,
          detection.box.y,
          detection.box.width,
          detection.box.height
        );

        // Circle perimeter guide matched to ball radius
        overCtx.strokeStyle = 'rgba(34, 197, 94, 0.55)';
        overCtx.lineWidth = 1.5;
        overCtx.beginPath();
        overCtx.arc(detection.x, detection.y, detection.radius, 0, Math.PI * 2);
        overCtx.stroke();

        // Center crosshair
        overCtx.fillStyle = '#ef4444';
        overCtx.beginPath();
        overCtx.arc(detection.x, detection.y, 3, 0, Math.PI * 2);
        overCtx.fill();

        const ballTag = `BALL ${(detection.confidence * 100).toFixed(0)}%`;
        overCtx.font = 'bold 10px JetBrains Mono';
        const tagW = overCtx.measureText(ballTag).width + 8;
        const tagY = Math.max(14, detection.box.y - 4);
        overCtx.fillStyle = 'rgba(2, 6, 23, 0.85)';
        overCtx.fillRect(detection.box.x, tagY - 11, tagW, 13);
        overCtx.fillStyle = '#4ade80';
        overCtx.fillText(ballTag, detection.box.x + 4, tagY - 1);
        overCtx.restore();
      }
    },
    [isCalibratingHoop]
  );

  // Sync canvas dimensions and playback metadata when video source loads
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const syncCanvasSize = () => {
      const vw = video.videoWidth || 720;
      const vh = video.videoHeight || 480;
      setProcSize((prev) => (prev.width === vw && prev.height === vh ? prev : { width: vw, height: vh }));
      if (overlayCanvasRef.current) {
        overlayCanvasRef.current.width = vw;
        overlayCanvasRef.current.height = vh;
      }
      if (maskCanvasRef.current) {
        maskCanvasRef.current.width = vw;
        maskCanvasRef.current.height = vh;
      }
    };

    const handleLoadedMetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setDuration(video.duration);
      } else {
        setDuration(3);
      }
      syncCanvasSize();
    };

    const handleLoadedData = () => {
      syncCanvasSize();
      const overlay = overlayCanvasRef.current;
      const overCtx = overlay?.getContext('2d');
      if (overlay && overCtx) {
        drawOverlayGraphics(
          overCtx,
          overlay.width,
          overlay.height,
          trackedPointsRef.current,
          lastDetectionRef.current,
          hoopZone,
          telemetry.releaseAngleDeg
        );
      }
    };

    const handleTimeUpdate = () => {
      setCurrentTime(video.currentTime);
    };

    const handleEnded = () => {
      setIsPlaying(false);
      if (
        uploadedFileRef.current &&
        !recordedCurrentShotRef.current &&
        latestTelemetryRef.current
      ) {
        recordShotIfNeeded(latestTelemetryRef.current, true);
      }
    };

    video.addEventListener('loadedmetadata', handleLoadedMetadata);
    video.addEventListener('loadeddata', handleLoadedData);
    video.addEventListener('timeupdate', handleTimeUpdate);
    video.addEventListener('ended', handleEnded);

    return () => {
      video.removeEventListener('loadedmetadata', handleLoadedMetadata);
      video.removeEventListener('loadeddata', handleLoadedData);
      video.removeEventListener('timeupdate', handleTimeUpdate);
      video.removeEventListener('ended', handleEnded);
    };
  }, [
    videoSrc,
    drawOverlayGraphics,
    hoopZone,
    telemetry.releaseAngleDeg,
    recordShotIfNeeded,
  ]);

  // Main Computer Vision Processing Loop
  const processCurrentFrame = useCallback(() => {
    const video = videoRef.current;
    const overlay = overlayCanvasRef.current;
    const maskCanvas = maskCanvasRef.current;
    if (!video || !overlay || !maskCanvas || video.readyState < 2) return;

    const width = overlay.width;
    const height = overlay.height;

    let offscreen = offscreenCanvasRef.current;
    if (!offscreen) {
      offscreen = document.createElement('canvas');
      offscreenCanvasRef.current = offscreen;
    }
    if (offscreen.width !== width || offscreen.height !== height) {
      offscreen.width = width;
      offscreen.height = height;
    }

    const offCtx = offscreen.getContext('2d', { willReadFrequently: true });
    const overCtx = overlay.getContext('2d');
    if (!offCtx || !overCtx) return;

    offCtx.drawImage(video, 0, 0, width, height);
    const frameImageData = offCtx.getImageData(0, 0, width, height);

    // 1. Generate OpenCV HSV Mask
    const { maskData } = generateHsvMask(frameImageData, settings, maskCanvas);

    // 2. Detect Basketball in Mask (passing hoopZone to filter stationary rim bar)
    const pts = trackedPointsRef.current;
    const lastKnownPoint = pts.length > 0 ? pts[pts.length - 1] : null;
    const prevRawPoint = lastRawPointRef.current;
    const detection = detectBasketballInMask(maskData, settings, prevRawPoint ?? lastKnownPoint, hoopZone);

    if (detection) {
      lastDetectionRef.current = detection;
      const frameTimestamp = isWebcamActive
        ? (performance.now() - liveStartTimeRef.current) / 1000
        : video.currentTime;

      const newPt: Point = {
        x: detection.x,
        y: detection.y,
        t: frameTimestamp,
      };
      lastRawPointRef.current = newPt;

      const timeRef = prevRawPoint ?? lastKnownPoint;
      const dtSinceLast = timeRef ? frameTimestamp - timeRef.t : 0;
      const jumpDist = timeRef ? Math.hypot(newPt.x - timeRef.x, newPt.y - timeRef.y) : 0;
      const isSceneCutOrGap =
        Boolean(timeRef) &&
        (dtSinceLast > 0.65 || (dtSinceLast >= 0 && dtSinceLast < 0.25 && jumpDist > Math.max(120, width * 0.18)));

      // Check if an already-settled shot has transitioned into a new upward shot release in continuous video
      let newContinuousShotSeed: Point[] | null = null;
      if (recordedCurrentShotRef.current && frameTimestamp > lastSettledTimeRef.current + 0.5) {
        const buf = postShotBufferRef.current;
        if (buf.length === 0 || Math.hypot(newPt.x - buf[buf.length - 1].x, newPt.y - buf[buf.length - 1].y) > 1.5) {
          buf.push(newPt);
          if (buf.length > 12) buf.shift();
        }
        if (buf.length >= 4) {
          const tail = buf.slice(-4);
          const risingThreeFrames =
            tail[1].y < tail[0].y - 2 &&
            tail[2].y < tail[1].y - 2 &&
            tail[3].y < tail[2].y - 2;
          const totalRise = tail[0].y - tail[3].y;
          if (risingThreeFrames && totalRise >= 24) {
            newContinuousShotSeed = tail;
          }
        }
      }

      // 2a. Video looped back to start
      if (!isWebcamActive && timeRef && frameTimestamp + 0.3 < timeRef.t) {
        if (
          uploadedFileRef.current &&
          !recordedCurrentShotRef.current &&
          latestTelemetryRef.current
        ) {
          recordShotIfNeeded(latestTelemetryRef.current, true);
        }
        trackedPointsRef.current = [newPt];
        lastOutcomeRef.current = 'ready';
        recordedCurrentShotRef.current = false;
        lastSettledTimeRef.current = 0;
        latestTelemetryRef.current = null;
        postShotBufferRef.current = [];
      } else if (isSceneCutOrGap) {
        // 2b. Video cut or long gap between shots: finalize any prior in-flight shot and start fresh
        if (
          uploadedFileRef.current &&
          !recordedCurrentShotRef.current &&
          latestTelemetryRef.current
        ) {
          recordShotIfNeeded(latestTelemetryRef.current, true);
        }
        trackedPointsRef.current = [newPt];
        lastOutcomeRef.current = 'ready';
        recordedCurrentShotRef.current = false;
        latestTelemetryRef.current = null;
        postShotBufferRef.current = [];
      } else if (newContinuousShotSeed) {
        // 2c. Continuous multi-shot footage: new upward release detected after prior shot settled
        trackedPointsRef.current = newContinuousShotSeed;
        lastOutcomeRef.current = 'ready';
        recordedCurrentShotRef.current = false;
        latestTelemetryRef.current = null;
        postShotBufferRef.current = [];
        const tel = computeTrajectoryTelemetry(newContinuousShotSeed, hoopZone);
        latestTelemetryRef.current = tel;
        setTelemetry(tel);
      } else if (!recordedCurrentShotRef.current) {
        // 2d. Actively tracking current shot arc
        // Ignore pre-release downward dribble/bounce below the rim so dribble points don't pollute release angle
        if (pts.length >= 6) {
          let minY = Infinity;
          for (const p of pts) {
            if (p.y < minY) minY = p.y;
          }
          if (minY > hoopZone.rimY + 70 && newPt.y > minY + 30) {
            // Low bounce well below rim, not a shot arc — reset trail cleanly
            trackedPointsRef.current = [newPt];
            lastOutcomeRef.current = 'ready';
            latestTelemetryRef.current = null;
          } else if (!lastKnownPoint || Math.hypot(newPt.x - lastKnownPoint.x, newPt.y - lastKnownPoint.y) > 1.5) {
            const nextPts = [...pts, newPt].slice(-120);
            trackedPointsRef.current = nextPts;

            const tel = computeTrajectoryTelemetry(nextPts, hoopZone);
            latestTelemetryRef.current = tel;
            setTelemetry(tel);

            if (tel.outcome === 'make' && lastOutcomeRef.current !== 'make') {
              confetti({
                particleCount: 50,
                spread: 60,
                origin: { y: 0.6 },
                colors: ['#f97316', '#eab308', '#22c55e'],
              });
            }

            let didResetInvalidArc = false;
            if (tel.outcome === 'make' || tel.outcome === 'miss') {
              if (isValidShotArc(tel)) {
                recordShotIfNeeded(tel, false);
                lastSettledTimeRef.current = frameTimestamp;
                postShotBufferRef.current = [];
              } else if (tel.outcome === 'miss') {
                trackedPointsRef.current = [newPt];
                lastOutcomeRef.current = 'ready';
                latestTelemetryRef.current = null;
                didResetInvalidArc = true;
              }
            }

            if (!didResetInvalidArc) {
              lastOutcomeRef.current = tel.outcome;
            }
          }
        } else if (!lastKnownPoint || Math.hypot(newPt.x - lastKnownPoint.x, newPt.y - lastKnownPoint.y) > 1.5) {
          const nextPts = [...pts, newPt].slice(-120);
          trackedPointsRef.current = nextPts;

          const tel = computeTrajectoryTelemetry(nextPts, hoopZone);
          latestTelemetryRef.current = tel;
          setTelemetry(tel);
          lastOutcomeRef.current = tel.outcome;
        }
      }
    }

    // 3. Draw Aligned Graphic Overlay
    drawOverlayGraphics(
      overCtx,
      width,
      height,
      trackedPointsRef.current,
      detection || lastDetectionRef.current,
      hoopZone,
      telemetry.releaseAngleDeg
    );
  }, [
    settings,
    hoopZone,
    isWebcamActive,
    telemetry.releaseAngleDeg,
    setTelemetry,
    drawOverlayGraphics,
    isValidShotArc,
    recordShotIfNeeded,
  ]);

  // Redraw overlay immediately when hoopZone or calibration mode changes while paused
  useEffect(() => {
    const overlay = overlayCanvasRef.current;
    if (!overlay) return;
    const overCtx = overlay.getContext('2d');
    if (!overCtx) return;
    drawOverlayGraphics(
      overCtx,
      overlay.width,
      overlay.height,
      trackedPointsRef.current,
      lastDetectionRef.current,
      hoopZone,
      telemetry.releaseAngleDeg
    );
  }, [hoopZone, isCalibratingHoop, drawOverlayGraphics, telemetry.releaseAngleDeg]);

  // RequestAnimationFrame animation runner
  useEffect(() => {
    let animId: number;
    const loop = () => {
      if (
        isWebcamActive ||
        (videoRef.current && (!videoRef.current.paused || isPlaying))
      ) {
        processCurrentFrame();
      }
      animId = requestAnimationFrame(loop);
    };
    animId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(animId);
  }, [isPlaying, isWebcamActive, processCurrentFrame]);

  // Handle Play/Pause
  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().then(() => setIsPlaying(true)).catch(console.error);
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  // Step Frame
  const stepFrame = (forward: boolean) => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    setIsPlaying(false);
    const step = 1 / 30;
    video.currentTime = Math.max(
      0,
      Math.min(video.duration || 3, video.currentTime + (forward ? step : -step))
    );
    setTimeout(processCurrentFrame, 50);
  };

  // Seek
  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const video = videoRef.current;
    if (!video) return;
    const newTime = Number(e.target.value);
    video.currentTime = newTime;
    setCurrentTime(newTime);
    setTimeout(processCurrentFrame, 30);
  };

  // Reset tracking
  const resetTracking = () => {
    const video = videoRef.current;
    if (video && !isWebcamActive) {
      video.currentTime = 0;
      setCurrentTime(0);
    }
    if (isWebcamActive) {
      liveStartTimeRef.current = performance.now();
    }
    recordedShotTimesRef.current = [];
    setUploadedShotCount(0);
    clearPointsAndTelemetry();
    setTimeout(processCurrentFrame, 30);
  };

  const getCanvasCoords = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const overlay = overlayCanvasRef.current;
    if (!overlay) return null;
    const rect = overlay.getBoundingClientRect();
    const scaleX = overlay.width / Math.max(1, rect.width);
    const scaleY = overlay.height / Math.max(1, rect.height);
    return {
      x: Math.round((e.clientX - rect.left) * scaleX),
      y: Math.round((e.clientY - rect.top) * scaleY),
      width: overlay.width,
      height: overlay.height,
    };
  };

  const adjustHoopSize = (deltaWidth: number) => {
    setHoopZone((prev) => {
      const nextWidth = Math.max(30, Math.min(260, prev.width + deltaWidth));
      const nextHeight = Math.max(28, Math.min(220, Math.round(nextWidth * 0.85)));
      const centerX = prev.x + prev.width / 2;
      return {
        ...prev,
        width: nextWidth,
        height: nextHeight,
        x: Math.max(0, Math.round(centerX - nextWidth / 2)),
        y: Math.max(0, Math.round(prev.rimY - nextHeight * 0.35)),
      };
    });
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isCalibratingHoop) return;
    const coords = getCanvasCoords(e);
    if (!coords) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    rimDragStartRef.current = { x: coords.x, y: coords.y };
    didRimDragRef.current = false;
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isCalibratingHoop || !rimDragStartRef.current) return;
    const coords = getCanvasCoords(e);
    if (!coords) return;

    const start = rimDragStartRef.current;
    const dx = Math.abs(coords.x - start.x);
    const dy = Math.abs(coords.y - start.y);
    if (Math.hypot(dx, dy) < 12) return;

    didRimDragRef.current = true;
    const rimW = Math.max(30, Math.min(260, Math.round(dx)));
    const rimH = Math.max(28, Math.min(220, Math.round(Math.max(dy, rimW * 0.85))));
    const centerX = Math.round((start.x + coords.x) / 2);
    const rimY = Math.round((start.y + coords.y) / 2);

    setHoopZone({
      x: Math.max(0, Math.min(coords.width - rimW, centerX - Math.round(rimW / 2))),
      y: Math.max(0, rimY - Math.round(rimH * 0.35)),
      width: rimW,
      height: rimH,
      rimY,
      backboardBox: null,
    });
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isCalibratingHoop || !rimDragStartRef.current) return;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    rimDragStartRef.current = null;
    if (didRimDragRef.current) {
      setIsCalibratingHoop(false);
    }
  };

  // Handle Canvas Click for Hoop or Ball HSV Calibration (1:1 aligned with procSize)
  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const overlay = overlayCanvasRef.current;
    if (!overlay || (!isCalibratingHoop && !isCalibratingBall)) return;

    if (isCalibratingHoop && didRimDragRef.current) {
      didRimDragRef.current = false;
      return;
    }

    const coords = getCanvasCoords(e);
    if (!coords) return;
    const clickX = coords.x;
    const clickY = coords.y;

    if (isCalibratingBall) {
      const video = videoRef.current;
      const maskCanvas = maskCanvasRef.current;
      if (!video || video.readyState < 2) {
        setIsCalibratingBall(false);
        return;
      }

      const width = overlay.width;
      const height = overlay.height;
      let offscreen = offscreenCanvasRef.current;
      if (!offscreen) {
        offscreen = document.createElement('canvas');
        offscreenCanvasRef.current = offscreen;
      }
      if (offscreen.width !== width || offscreen.height !== height) {
        offscreen.width = width;
        offscreen.height = height;
      }

      const offCtx = offscreen.getContext('2d', { willReadFrequently: true });
      if (!offCtx) return;

      offCtx.drawImage(video, 0, 0, width, height);
      const frameImageData = offCtx.getImageData(0, 0, width, height);

      const calibrated = calibrateBallHsvAtPoint(frameImageData, clickX, clickY, settings);
      setSettings(calibrated.settings);
      const [r, g, b] = calibrated.sampledRgb;
      onBallCalibrated?.(`rgb(${r}, ${g}, ${b})`);

      if (maskCanvas) {
        const { maskData } = generateHsvMask(frameImageData, calibrated.settings, maskCanvas);
        const detection = detectBasketballInMask(maskData, calibrated.settings, null, hoopZone);
        if (detection) {
          lastDetectionRef.current = detection;
        }
      }

      const overCtx = overlay.getContext('2d');
      if (overCtx) {
        drawOverlayGraphics(
          overCtx,
          width,
          height,
          trackedPointsRef.current,
          lastDetectionRef.current,
          hoopZone,
          telemetry.releaseAngleDeg
        );
      }

      setIsCalibratingBall(false);
      return;
    }

    const rimW = Math.max(30, Math.min(260, hoopZone.width || Math.round(overlay.width * 0.1)));
    const rimH = Math.max(28, Math.min(220, hoopZone.height || Math.round(rimW * 0.85)));

    setHoopZone({
      x: Math.max(0, Math.min(overlay.width - rimW, clickX - Math.round(rimW / 2))),
      y: Math.max(0, clickY - Math.round(rimH * 0.35)),
      width: rimW,
      height: rimH,
      rimY: clickY,
      backboardBox: null,
    });
    setIsCalibratingHoop(false);
  };

  // Core File Process Function (used by file input and drag-and-drop)
  const processUploadedFile = (file: File) => {
    if (!file.type.startsWith('video/')) {
      alert('Please upload a valid video file (.mp4, .mov, .webm, .m4v).');
      return;
    }

    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    const nextFile = { name: file.name, size: `${sizeMb} MB` };
    uploadedFileRef.current = nextFile;
    setUploadedFile(nextFile);
    setUploadedShotCount(0);
    recordedShotTimesRef.current = [];
    setCameraError(null);

    if (isWebcamActive) {
      if (videoRef.current?.srcObject) {
        const stream = videoRef.current.srcObject as MediaStream;
        stream.getTracks().forEach((track) => track.stop());
        videoRef.current.srcObject = null;
      }
      setIsWebcamActive(false);
    }

    clearPointsAndTelemetry();
    const url = URL.createObjectURL(file);
    setVideoSrc(url);
    if (videoRef.current) {
      videoRef.current.srcObject = null;
      videoRef.current.src = url;
      videoRef.current.load();
      videoRef.current.play().then(() => setIsPlaying(true)).catch(() => setIsPlaying(false));
    }
    setIsUploadModalOpen(false);
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      processUploadedFile(file);
    }
    if (e.target) e.target.value = '';
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      processUploadedFile(file);
    }
  };

  // Real-time Camera Streaming Toggle
  const startWebcam = useCallback(async () => {
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Live camera streaming requires a browser with camera mediaDevices support.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          facingMode: 'environment',
        },
        audio: false,
      });

      setVideoSrc(null);
      uploadedFileRef.current = null;
      setUploadedFile(null);
      setUploadedShotCount(0);
      recordedShotTimesRef.current = [];
      clearPointsAndTelemetry();
      liveStartTimeRef.current = performance.now();

      if (videoRef.current) {
        videoRef.current.removeAttribute('src');
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setIsPlaying(true);
        setIsWebcamActive(true);
      }
    } catch (err: any) {
      const msg =
        err?.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access in browser settings to stream live.'
          : 'No active camera device found or camera is in use by another app.';
      setCameraError(msg);
    }
  }, [clearPointsAndTelemetry]);

  const stopWebcam = useCallback(() => {
    clearActiveSource();
  }, [clearActiveSource]);

  useEffect(() => {
    if (!webcamToggleSignal) return;
    if (isWebcamActive) {
      stopWebcam();
    } else {
      startWebcam();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [webcamToggleSignal]);

  return (
    <div className="space-y-4">
      {/* Top Video Sources, Live Camera Streaming & Auto-Locate Toolbar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 sm:p-4 shadow-md space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Left: Primary Input Sources (Upload & Live Camera Stream) */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-2 text-xs font-bold text-slate-950 bg-gradient-to-r from-amber-400 to-amber-500 hover:from-amber-300 hover:to-amber-400 rounded-lg shadow-sm flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0"
              title="Upload your own basketball video"
            >
              <Upload className="w-4 h-4" />
              <span>Upload Video</span>
            </button>

            {/* Real-Time Camera Streaming Button */}
            <button
              onClick={isWebcamActive ? stopWebcam : startWebcam}
              className={`px-3.5 py-2 text-xs font-bold rounded-lg shadow-sm flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0 ${
                isWebcamActive
                  ? 'bg-rose-600 hover:bg-rose-500 text-white ring-2 ring-rose-400/40'
                  : 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/40'
              }`}
              title="Enable real-time camera streaming for live basketball tracking"
            >
              {isWebcamActive ? (
                <>
                  <VideoOff className="w-4 h-4" />
                  <span>Stop Live Camera</span>
                </>
              ) : (
                <>
                  <Camera className="w-4 h-4 text-emerald-400" />
                  <span>Start Live Camera</span>
                </>
              )}
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="video/*,.mp4,.mov,.webm,.m4v,.avi"
              onChange={handleFileInputChange}
              className="hidden"
            />
          </div>
        </div>

        {/* Active File / Camera Error Row */}
        {(uploadedFile || cameraError || isWebcamActive) && (
          <div className="pt-2.5 border-t border-slate-800/70 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              {uploadedFile && (
                <div className="flex items-center gap-2 text-amber-300 font-medium">
                  <FileVideo className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate max-w-[180px] sm:max-w-xs">{uploadedFile.name}</span>
                  <span className="text-slate-500 font-mono">({uploadedFile.size})</span>
                  <button
                    onClick={clearActiveSource}
                    className="p-0.5 hover:bg-slate-800 rounded text-slate-400 hover:text-white"
                    title="Unload video"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {cameraError && (
                <div className="flex items-center gap-1.5 text-rose-400">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{cameraError}</span>
                </div>
              )}
            </div>

            {isWebcamActive && (
              <button
                onClick={resetTracking}
                className="px-2.5 py-1 text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-md border border-slate-700 transition-colors"
              >
                Clear Shot Arc
              </button>
            )}
          </div>
        )}
      </div>

      {/* Main Video Viewport Card with Drag & Drop */}
      <div
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`relative bg-black border rounded-xl overflow-hidden shadow-2xl aspect-[16/9] flex items-center justify-center transition-all ${
          isDragging
            ? 'border-amber-500 ring-4 ring-amber-500/20 bg-slate-900'
            : 'border-slate-800'
        }`}
      >
        {/* Drag Over Overlay Prompt */}
        {isDragging && (
          <div className="absolute inset-0 z-40 bg-slate-950/90 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center">
            <div className="w-16 h-16 rounded-full bg-amber-500/20 border border-amber-500 text-amber-400 flex items-center justify-center mb-3 animate-bounce">
              <Upload className="w-8 h-8" />
            </div>
            <h3 className="text-base font-bold text-white font-display mb-1">
              Drop Basketball Video to Track
            </h3>
            <p className="text-xs text-slate-400">
              Release to begin OpenCV HSV tracking and parabolic arc telemetry
            </p>
          </div>
        )}

        {/* Empty State Prompt when no video or camera is active */}
        {!videoSrc && !isWebcamActive && !isDragging && (
          <div className="absolute inset-0 z-20 bg-slate-950/90 flex flex-col items-center justify-center p-6 text-center">
            <div className="w-12 h-12 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center mb-3">
              <FileVideo className="w-6 h-6" />
            </div>
            <h3 className="text-sm sm:text-base font-bold text-white font-display mb-1">
              Load a Basketball Video to Track
            </h3>
            <p className="text-xs text-slate-400 max-w-md mb-4">
              Drop an MP4/MOV/WebM clip here, upload a recording, or stream your live camera.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-2 text-xs font-bold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-lg transition-colors flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Video</span>
              </button>
              <button
                onClick={startWebcam}
                className="px-3.5 py-2 text-xs font-bold text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 rounded-lg transition-colors flex items-center gap-1.5"
              >
                <Camera className="w-3.5 h-3.5" />
                <span>Start Live Camera</span>
              </button>
            </div>
          </div>
        )}

        {/* Calibrating Hoop / Ball Notice */}
        {isCalibratingHoop && (
          <div className="absolute top-12 left-1/2 -translate-x-1/2 z-30 bg-amber-500 text-slate-950 text-xs font-bold px-3.5 py-1.5 rounded-full shadow-lg flex items-center gap-2.5 whitespace-nowrap">
            <span>Click rim center or drag across rim</span>
            <span className="h-3.5 w-px bg-slate-950/30" />
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => adjustHoopSize(-10)}
                className="w-5 h-5 rounded-full bg-slate-950/15 hover:bg-slate-950/30 flex items-center justify-center font-mono text-xs"
                title="Decrease hoop size"
              >
                -
              </button>
              <span className="font-mono text-[11px] min-w-[54px] text-center">
                {hoopZone.width}×{hoopZone.height}
              </span>
              <button
                type="button"
                onClick={() => adjustHoopSize(10)}
                className="w-5 h-5 rounded-full bg-slate-950/15 hover:bg-slate-950/30 flex items-center justify-center font-mono text-xs"
                title="Increase hoop size"
              >
                +
              </button>
            </div>
          </div>
        )}
        {isCalibratingBall && (
          <div className="absolute top-12 left-1/2 -translate-x-1/2 z-30 bg-emerald-400 text-slate-950 text-xs font-bold px-4 py-1.5 rounded-full shadow-lg whitespace-nowrap">
            Click directly on the basketball to calibrate HSV parameters
          </div>
        )}

        {viewMode === 'split' ? (
          /* Split View: Left = Aspect-matched Video + Overlay, Right = Aspect-matched Binary Mask */
          (() => {
            const splitSizeClass =
              procSize.width / Math.max(1, procSize.height) >= 8 / 9
                ? 'w-full max-h-full'
                : 'h-full max-w-full';
            return (
              <div className="grid grid-cols-2 w-full h-full">
                <div className="relative w-full h-full border-r border-slate-800 flex items-center justify-center bg-black overflow-hidden p-1">
                  <div
                    className={`relative ${splitSizeClass} flex items-center justify-center`}
                    style={{ aspectRatio: `${procSize.width} / ${procSize.height}` }}
                  >
                    <video
                      ref={videoRef}
                      src={videoSrc || undefined}
                      playsInline
                      muted
                      loop={!isWebcamActive}
                      className="w-full h-full object-contain block"
                    />
                    <canvas
                      ref={overlayCanvasRef}
                      onPointerDown={handleCanvasPointerDown}
                      onPointerMove={handleCanvasPointerMove}
                      onPointerUp={handleCanvasPointerUp}
                      onClick={handleCanvasClick}
                      className={`absolute inset-0 w-full h-full cursor-crosshair ${
                        isCalibratingHoop || isCalibratingBall ? 'touch-none' : ''
                      }`}
                    />
                  </div>
                  <span className="absolute top-2 left-2 z-20 text-[10px] font-mono font-bold bg-slate-950/85 px-2 py-0.5 rounded text-slate-300 border border-slate-800">
                    Tracking Overlay
                  </span>
                </div>

                <div className="relative w-full h-full flex items-center justify-center bg-black overflow-hidden p-1">
                  <div
                    className={`relative ${splitSizeClass} flex items-center justify-center`}
                    style={{ aspectRatio: `${procSize.width} / ${procSize.height}` }}
                  >
                    <canvas ref={maskCanvasRef} className="w-full h-full object-contain block" />
                  </div>
                  <span className="absolute top-2 left-2 z-20 text-[10px] font-mono font-bold bg-slate-950/85 px-2 py-0.5 rounded text-amber-400 border border-slate-800">
                    OpenCV HSV Binary Mask
                  </span>
                </div>
              </div>
            );
          })()
        ) : (
          /* Single Full Viewport (Annotated Tracking or Binary Mask) with 1:1 Aspect-Locked Overlay */
          (() => {
            const singleSizeClass =
              procSize.width / Math.max(1, procSize.height) >= 16 / 9
                ? 'w-full max-h-full'
                : 'h-full max-w-full';
            return (
              <div className="relative w-full h-full flex items-center justify-center bg-black overflow-hidden">
                <div
                  className={`relative ${singleSizeClass} flex items-center justify-center`}
                  style={{ aspectRatio: `${procSize.width} / ${procSize.height}` }}
                >
                  <video
                    ref={videoRef}
                    src={videoSrc || undefined}
                    playsInline
                    muted
                    loop={!isWebcamActive}
                    className={`w-full h-full object-contain block ${
                      viewMode === 'binary_mask' ? 'opacity-0 pointer-events-none' : ''
                    }`}
                  />
                  <canvas
                    ref={maskCanvasRef}
                    className={
                      viewMode === 'binary_mask'
                        ? 'absolute inset-0 w-full h-full object-contain block'
                        : 'hidden'
                    }
                  />
                  <canvas
                    ref={overlayCanvasRef}
                    onPointerDown={handleCanvasPointerDown}
                    onPointerMove={handleCanvasPointerMove}
                    onPointerUp={handleCanvasPointerUp}
                    onClick={handleCanvasClick}
                    className={`absolute inset-0 w-full h-full cursor-crosshair ${
                      isCalibratingHoop || isCalibratingBall ? 'touch-none' : ''
                    }`}
                  />
                </div>
              </div>
            );
          })()
        )}

        {/* View Mode Switcher Floating Control (when local video or live camera is active) */}
        {(videoSrc || isWebcamActive) && (
          <div className="absolute top-3 right-3 z-20 flex items-center gap-1 p-1 bg-slate-950/85 backdrop-blur-md border border-slate-800 rounded-lg">
            <button
              onClick={() => setViewMode('annotated')}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'annotated'
                  ? 'bg-slate-800 text-white shadow-sm ring-1 ring-slate-700'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Tracking
            </button>
            <button
              onClick={() => setViewMode('binary_mask')}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'binary_mask'
                  ? 'bg-slate-800 text-white shadow-sm ring-1 ring-slate-700'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              HSV Mask
            </button>
            <button
              onClick={() => setViewMode('split')}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'split'
                  ? 'bg-slate-800 text-white shadow-sm ring-1 ring-slate-700'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Split
            </button>
          </div>
        )}

        {/* Active Shot Status Label */}
        <div className="absolute top-3 left-3 z-20 flex items-center gap-2 text-xs font-mono text-slate-300 bg-slate-950/85 backdrop-blur-sm px-2.5 py-1 rounded-md border border-slate-800">
          {uploadedFile ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-white font-medium truncate max-w-[140px] sm:max-w-xs">
                {uploadedFile.name}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-400">{procSize.width}×{procSize.height}</span>
              {uploadedShotCount > 0 && (
                <>
                  <span className="text-slate-500">·</span>
                  <span className="text-amber-400 font-semibold">
                    {uploadedShotCount} {uploadedShotCount === 1 ? 'shot' : 'shots'}
                  </span>
                </>
              )}
            </>
          ) : isWebcamActive ? (
            <>
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
              <span className="text-emerald-300 font-semibold">LIVE CAMERA STREAM</span>
              {uploadedShotCount > 0 && (
                <>
                  <span className="text-slate-500">·</span>
                  <span className="text-amber-400 font-semibold">
                    {uploadedShotCount} {uploadedShotCount === 1 ? 'shot' : 'shots'}
                  </span>
                </>
              )}
            </>
          ) : (
            <span>No Video Loaded</span>
          )}
        </div>

        {/* Video Scrubber & Playback Controls Bar (when local video or live camera is active) */}
        {(videoSrc || isWebcamActive) && (
          <div className="absolute bottom-0 inset-x-0 z-20 bg-gradient-to-t from-slate-950/95 via-slate-950/70 to-transparent p-3 sm:p-4 pt-8">
            {!isWebcamActive && (
              <div className="relative flex items-center mb-2.5 group">
                <input
                  type="range"
                  min="0"
                  max={duration || 3}
                  step="0.01"
                  value={currentTime}
                  onChange={handleSeek}
                  className="w-full accent-amber-500 h-1.5 bg-slate-800/80 rounded-lg cursor-pointer"
                />
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-slate-300">
              <div className="flex items-center gap-2">
                {!isWebcamActive && (
                  <>
                    <button
                      onClick={togglePlay}
                      className="w-8 h-8 rounded-full bg-amber-500 hover:bg-amber-400 text-slate-950 flex items-center justify-center font-bold shadow-md transition-colors"
                      title={isPlaying ? 'Pause' : 'Play'}
                    >
                      {isPlaying ? (
                        <Pause className="w-4 h-4 fill-current" />
                      ) : (
                        <Play className="w-4 h-4 fill-current ml-0.5" />
                      )}
                    </button>

                    <button
                      onClick={() => stepFrame(false)}
                      className="p-1.5 rounded-md hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors"
                      title="Step backward 1 frame"
                    >
                      <SkipBack className="w-4 h-4" />
                    </button>

                    <button
                      onClick={() => stepFrame(true)}
                      className="p-1.5 rounded-md hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors"
                      title="Step forward 1 frame"
                    >
                      <SkipForward className="w-4 h-4" />
                    </button>
                  </>
                )}

                <button
                  onClick={resetTracking}
                  className="p-1.5 rounded-md hover:bg-slate-800 text-slate-400 hover:text-slate-200 transition-colors flex items-center gap-1"
                  title="Reset tracked points"
                >
                  <RotateCcw className="w-4 h-4" />
                  {isWebcamActive && <span className="text-[11px]">Reset Arc</span>}
                </button>

                {!isWebcamActive && (
                  <span className="font-mono text-slate-400 tabular-nums ml-2">
                    {currentTime.toFixed(2)}s / {duration.toFixed(2)}s
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                {!isWebcamActive && (
                  <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-md p-0.5">
                    {[0.25, 0.5, 1].map((spd) => (
                      <button
                        key={spd}
                        onClick={() => {
                          setPlaybackSpeed(spd);
                          if (videoRef.current) videoRef.current.playbackRate = spd;
                        }}
                        className={`px-2 py-0.5 text-[11px] font-mono rounded ${
                          playbackSpeed === spd
                            ? 'bg-amber-500/20 text-amber-400 font-bold'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>
                )}

                <button
                  onClick={() => {
                    const next = !isCalibratingBall;
                    setIsCalibratingBall(next);
                    if (next) setIsCalibratingHoop(false);
                  }}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors flex items-center gap-1.5 ${
                    isCalibratingBall
                      ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                  }`}
                  title="Click on the basketball to sample and calibrate HSV parameters"
                >
                  <Pipette className="w-3.5 h-3.5" />
                  <span>Calibrate Ball</span>
                </button>

                <button
                  onClick={() => {
                    const next = !isCalibratingHoop;
                    setIsCalibratingHoop(next);
                    if (next) setIsCalibratingBall(false);
                  }}
                  className={`px-2.5 py-1 text-xs font-semibold rounded-md border transition-colors flex items-center gap-1.5 ${
                    isCalibratingHoop
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                  }`}
                  title="Click on the rim to adjust hoop overlay manually"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  <span>Calibrate Rim</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Upload Modal (Dedicated Dialog) */}
      {isUploadModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl max-w-lg w-full p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-4">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-md bg-amber-500/10 text-amber-400 border border-amber-500/20">
                  <Upload className="w-4 h-4" />
                </div>
                <h3 className="text-base font-bold text-white font-display">
                  Upload Basketball Video
                </h3>
              </div>
              <button
                onClick={() => setIsUploadModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-200 rounded-lg hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-400 mb-4 leading-relaxed">
              Upload a basketball shooting video recorded from the side or baseline angle. All HSV color masking, ball contour detection, and trajectory physics run locally in your browser.
            </p>

            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className="border-2 border-dashed border-slate-700 hover:border-amber-500/80 bg-slate-950/60 rounded-xl p-8 text-center cursor-pointer transition-colors group mb-4"
            >
              <div className="w-12 h-12 rounded-full bg-amber-500/10 text-amber-400 flex items-center justify-center mx-auto mb-3 group-hover:scale-110 transition-transform">
                <Upload className="w-6 h-6" />
              </div>
              <p className="text-xs font-semibold text-slate-200">
                Click to browse or drag & drop video here
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Supports MP4, MOV, WebM, M4V (up to 100MB)
              </p>
            </div>

            <div className="bg-slate-950/60 border border-slate-800 rounded-lg p-3 text-xs text-slate-400 mb-4">
              <span className="font-semibold text-slate-300 block mb-1 flex items-center gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                Manual Calibration Tips:
              </span>
              <ul className="list-disc pl-4 space-y-1 text-[11px]">
                <li>Click &quot;Calibrate Rim&quot; and click the hoop rim center in the video frame.</li>
                <li>Use the HSV sliders or lighting presets in the right panel to isolate the basketball.</li>
                <li>Switch to &quot;Split&quot; view to inspect the live binary mask alongside your video.</li>
              </ul>
            </div>

            <div className="flex justify-end gap-2">
              <button
                onClick={() => setIsUploadModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-400 hover:text-white rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
