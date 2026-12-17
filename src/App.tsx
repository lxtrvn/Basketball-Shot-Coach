import React, { useState, useEffect, useCallback } from 'react';
import { Header } from './components/Header';
import { VideoStudio } from './components/VideoStudio';
import { TelemetryHud } from './components/TelemetryHud';
import { CvControls } from './components/CvControls';
import { TrajectoryVisualizer } from './components/TrajectoryVisualizer';
import { ArchitectureGuide } from './components/ArchitectureGuide';
import { OfflineIndicator } from './components/OfflineIndicator';
import { HSVSettings, HoopZone, ShotTrajectory, ShotHistoryEntry } from './types/tracker';
import { Upload, Camera, VideoOff } from 'lucide-react';

const SHOT_HISTORY_STORAGE_KEY = 'hoopvision_shot_history_v1';

function loadInitialShotHistory(): ShotHistoryEntry[] {
  try {
    const raw = localStorage.getItem(SHOT_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ShotHistoryEntry =>
        item && (item.sourceType === 'upload' || item.sourceType === 'live_cam')
    );
  } catch {
    return [];
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<'tracker' | 'telemetry' | 'architecture'>('tracker');

  // OpenCV Basketball Leather HSV Thresholds (OpenCV H: 0-180)
  const [settings, setSettings] = useState<HSVSettings>({
    hMin: 8,
    hMax: 26,
    sMin: 120,
    sMax: 255,
    vMin: 70,
    vMax: 255,
    minArea: 80,
    maxArea: 3500,
    minCircularity: 0.65,
  });

  // Target Rim Calibration Zone
  const [hoopZone, setHoopZone] = useState<HoopZone>({
    x: 600,
    y: 160,
    width: 70,
    height: 60,
    rimY: 180,
  });

  // Real-time Shot Telemetry
  const [telemetry, setTelemetry] = useState<ShotTrajectory>({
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

  const [isCalibratingHoop, setIsCalibratingHoop] = useState(false);
  const [isCalibratingBall, setIsCalibratingBall] = useState(false);
  const [calibratedBallColor, setCalibratedBallColor] = useState<string | null>(null);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [webcamToggleSignal, setWebcamToggleSignal] = useState(0);
  const [isWebcamActive, setIsWebcamActive] = useState(false);
  const [shotHistory, setShotHistory] = useState<ShotHistoryEntry[]>(loadInitialShotHistory);

  useEffect(() => {
    try {
      localStorage.setItem(SHOT_HISTORY_STORAGE_KEY, JSON.stringify(shotHistory));
    } catch {
      // Ignore storage quota / private browsing errors
    }
  }, [shotHistory]);

  const handleRecordShot = useCallback(
    (entry: Omit<ShotHistoryEntry, 'id' | 'shotNumber' | 'timestamp'>) => {
      setShotHistory((prev) => {
        const nextNumber = prev.reduce((max, item) => Math.max(max, item.shotNumber), 0) + 1;
        const newEntry: ShotHistoryEntry = {
          ...entry,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          shotNumber: nextNumber,
          timestamp: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        };
        return [...prev, newEntry];
      });
    },
    []
  );

  const handleClearHistory = useCallback(() => {
    setShotHistory([]);
  }, []);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      {/* Header */}
      <Header
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        onOpenUpload={() => setIsUploadModalOpen(true)}
      />

      {/* Main Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Tab 1: Video CV Tracker */}
        {activeTab === 'tracker' && (
          <div className="space-y-6">
            {/* Top Workspace Split */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left / Center Video Viewport (8 cols) */}
              <div className="lg:col-span-8 space-y-6">
                <VideoStudio
                  settings={settings}
                  setSettings={setSettings}
                  hoopZone={hoopZone}
                  setHoopZone={setHoopZone}
                  telemetry={telemetry}
                  setTelemetry={setTelemetry}
                  isCalibratingHoop={isCalibratingHoop}
                  setIsCalibratingHoop={setIsCalibratingHoop}
                  isCalibratingBall={isCalibratingBall}
                  setIsCalibratingBall={setIsCalibratingBall}
                  onBallCalibrated={setCalibratedBallColor}
                  isUploadModalOpen={isUploadModalOpen}
                  setIsUploadModalOpen={setIsUploadModalOpen}
                  webcamToggleSignal={webcamToggleSignal}
                  onWebcamActiveChange={setIsWebcamActive}
                  onRecordShot={handleRecordShot}
                />

                {/* Telemetry HUD */}
                <TelemetryHud
                  telemetry={telemetry}
                  shotHistory={shotHistory}
                  onClearHistory={handleClearHistory}
                />
              </div>

              {/* Right Sidebar Controls (4 cols) */}
              <div className="lg:col-span-4 space-y-6">
                {/* OpenCV Filter Tuning */}
                <CvControls
                  settings={settings}
                  setSettings={setSettings}
                  hoopZone={hoopZone}
                  setHoopZone={setHoopZone}
                  isCalibratingHoop={isCalibratingHoop}
                  setIsCalibratingHoop={setIsCalibratingHoop}
                  isCalibratingBall={isCalibratingBall}
                  setIsCalibratingBall={setIsCalibratingBall}
                  calibratedBallColor={calibratedBallColor}
                  onResetBallColor={() => setCalibratedBallColor(null)}
                />

                {/* Video Inputs Panel (Upload & Live Cam) */}
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-5 shadow-lg space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-slate-200 uppercase tracking-wider flex items-center gap-2">
                      <Upload className="w-4 h-4 text-amber-400" />
                      <span>Video Input Sources</span>
                    </h4>
                    <span className="text-[10px] text-slate-500 font-mono">Upload / Live Cam</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Upload a local basketball clip or enable live camera streaming to track shooting mechanics locally.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setIsUploadModalOpen(true)}
                      className="py-2.5 px-3 bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white font-semibold text-xs rounded-lg border border-slate-700 transition-colors flex items-center justify-center gap-1.5"
                    >
                      <Upload className="w-3.5 h-3.5 text-amber-400" />
                      <span>Upload Video</span>
                    </button>
                    <button
                      onClick={() => setWebcamToggleSignal((n) => n + 1)}
                      className={`py-2.5 px-3 font-semibold text-xs rounded-lg border transition-colors flex items-center justify-center gap-1.5 ${
                        isWebcamActive
                          ? 'bg-rose-600 hover:bg-rose-500 text-white border-rose-500'
                          : 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border-emerald-500/40'
                      }`}
                    >
                      {isWebcamActive ? (
                        <>
                          <VideoOff className="w-3.5 h-3.5" />
                          <span>Stop Live Cam</span>
                        </>
                      ) : (
                        <>
                          <Camera className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Live Cam</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Shot Trajectory Analytics */}
        {activeTab === 'telemetry' && (
          <div className="space-y-6">
            <TrajectoryVisualizer telemetry={telemetry} hoopZone={hoopZone} />
            <TelemetryHud
              telemetry={telemetry}
              shotHistory={shotHistory}
              onClearHistory={handleClearHistory}
            />
          </div>
        )}

        {/* Tab 3: Architecture & CV Math */}
        {activeTab === 'architecture' && <ArchitectureGuide />}
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-800 bg-slate-950 py-6 text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-slate-300 font-display">HoopVision CV</span>
            <span>·</span>
            <span>Client-Side OpenCV Basketball Tracking &amp; Trajectory Physics</span>
          </div>

          <div className="flex items-center gap-4 text-slate-400">
            <span>HSV Bandpass</span>
            <span>·</span>
            <span>Circularity Index</span>
            <span>·</span>
            <span>Parabolic Polynomial Regression</span>
          </div>
        </div>
      </footer>

      <OfflineIndicator />
    </div>
  );
}
