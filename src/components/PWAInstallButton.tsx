import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState<'ios' | 'android' | null>(null);

  if (isInstalled) {
    return null;
  }

  const guideModal = showGuideModal && (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-sm rounded-xl bg-slate-900 border border-slate-800 p-5 shadow-2xl">
        <div className="flex items-center justify-between pb-3 border-b border-slate-800 mb-3">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
              <Smartphone className="w-4 h-4" />
            </div>
            <h3 className="text-sm font-bold text-white font-display">
              {showGuideModal === 'ios' ? 'Install on iPhone / iPad' : 'Install on Android'}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setShowGuideModal(null)}
            className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {showGuideModal === 'ios' ? (
          <ol className="text-xs text-slate-300 space-y-2 list-decimal pl-4 leading-relaxed">
            <li>
              Tap the <strong className="text-white">Share</strong> icon in Safari&apos;s toolbar.
            </li>
            <li>
              Scroll down and tap <strong className="text-white">Add to Home Screen</strong>.
            </li>
            <li>
              Tap <strong className="text-white">Add</strong> to launch HoopVision fullscreen.
            </li>
          </ol>
        ) : (
          <ol className="text-xs text-slate-300 space-y-2 list-decimal pl-4 leading-relaxed">
            <li>
              Open this page directly in <strong className="text-white">Google Chrome</strong> on
              your Android device (outside any in-app preview frame).
            </li>
            <li>
              Tap the <strong className="text-white">⋮ Menu</strong> button in Chrome&apos;s top-right
              corner.
            </li>
            <li>
              Tap <strong className="text-white">Install app</strong> (or{' '}
              <strong className="text-white">Add to Home screen</strong>) to install HoopVision.
            </li>
          </ol>
        )}

        <button
          type="button"
          onClick={() => setShowGuideModal(null)}
          className="mt-4 w-full rounded-lg bg-slate-800 hover:bg-slate-700 py-2 text-xs font-semibold text-slate-200 border border-slate-700 transition-colors"
        >
          Got it
        </button>
      </div>
    </div>
  );

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 rounded-lg transition-all whitespace-nowrap shrink-0"
        title="Install HoopVision as an app on your device"
      >
        <Download className="w-3.5 h-3.5 text-emerald-400" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS || isAndroid) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuideModal(isIOS ? 'ios' : 'android')}
          className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 rounded-lg transition-all whitespace-nowrap shrink-0"
          title="How to install HoopVision on your phone"
        >
          <Download className="w-3.5 h-3.5 text-emerald-400" />
          <span>{isIOS ? 'Install iOS' : 'Install App'}</span>
        </button>
        {guideModal}
      </>
    );
  }

  return null;
};
