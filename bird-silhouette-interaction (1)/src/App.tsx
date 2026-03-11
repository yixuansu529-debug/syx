import React, { useEffect, useRef, useState, useCallback } from 'react';
import { 
  FilesetResolver, 
  ImageSegmenter, 
  HandLandmarker, 
  FaceLandmarker,
  ImageSegmenterResult,
  HandLandmarkerResult,
  FaceLandmarkerResult
} from '@mediapipe/tasks-vision';
import { Camera, Bird as BirdIcon, RefreshCw, Settings2, Info, Hand, ExternalLink, Image as ImageIcon, Trash2, Download, X } from 'lucide-react';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { motion, AnimatePresence } from 'motion/react';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// --- Types ---

interface Point {
  x: number;
  y: number;
}

interface Bird {
  id: number;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  color: string;
  size: number;
  state: 'flying' | 'perched';
  isStartled: boolean;
  beakOpen: number; // 0 to 1 for animation
  angle: number;
  wingPhase: number;
  speed: number;
  type: number; // 0: round, 1: long, 2: tiny
}

// --- Constants ---

const BIRD_COLORS = [
  '#FF0000', '#00FF00', '#0000FF', '#FFFF00', '#FF00FF', '#00FFFF',
  '#FF4500', '#32CD32', '#1E90FF', '#FFD700', '#FF1493', '#8A2BE2',
  '#00FA9A', '#FF8C00', '#7FFF00', '#00CED1', '#FF69B4', '#9400D3'
];

const MAX_BIRDS = 60;
const BIRD_SPAWN_DELAY = 2000; // Faster spawning but more birds total

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const birdsRef = useRef<Bird[]>([]);
  const [isActive, setIsActive] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showMask, setShowMask] = useState(false);
  const [birdCount, setBirdCount] = useState(0);
  const [isIframe, setIsIframe] = useState(false);
  const [photos, setPhotos] = useState<string[]>([]);
  const [showGallery, setShowGallery] = useState(false);

  const segmenterRef = useRef<ImageSegmenter | null>(null);
  const handLandmarkerRef = useRef<HandLandmarker | null>(null);
  const faceLandmarkerRef = useRef<FaceLandmarker | null>(null);
  const requestRef = useRef<number | null>(null);
  const lastSpawnTime = useRef<number>(0);
  const silhouetteEdges = useRef<Point[]>([]);
  const handPoints = useRef<Point[]>([]);
  const isMouthOpenRef = useRef(false);
  const isActiveRef = useRef(false);

  useEffect(() => {
    setIsIframe(window.self !== window.top);
  }, []);

  // --- Bird Logic ---

  const createBird = (canvasWidth: number, canvasHeight: number): Bird => {
    const side = Math.floor(Math.random() * 4);
    let x = 0, y = 0;
    
    // Spawn from off-screen
    if (side === 0) { x = -50; y = Math.random() * canvasHeight; }
    else if (side === 1) { x = canvasWidth + 50; y = Math.random() * canvasHeight; }
    else if (side === 2) { x = Math.random() * canvasWidth; y = -50; }
    else { x = Math.random() * canvasWidth; y = canvasHeight + 50; }

    return {
      id: Date.now() + Math.random(),
      x,
      y,
      targetX: x,
      targetY: y,
      color: BIRD_COLORS[Math.floor(Math.random() * BIRD_COLORS.length)],
      size: 6 + Math.random() * 6, // Smaller size (was 14-24)
      state: 'flying',
      isStartled: false,
      beakOpen: 0,
      angle: 0,
      wingPhase: 0,
      speed: 1.8 + Math.random() * 2.2, // Increased speed (was 0.6-1.4)
      type: Math.floor(Math.random() * 3)
    };
  };

  const drawBird = (ctx: CanvasRenderingContext2D, bird: Bird) => {
    ctx.save();
    ctx.translate(bird.x, bird.y);
    
    // Face the direction of travel if flying
    if (bird.state === 'flying') {
      const dx = bird.targetX - bird.x;
      const dy = bird.targetY - bird.y;
      const angle = Math.atan2(dy, dx);
      ctx.rotate(angle);
    }

    ctx.fillStyle = bird.color;
    
    // Body
    ctx.beginPath();
    if (bird.type === 0) {
      ctx.ellipse(0, 0, bird.size, bird.size * 0.8, 0, 0, Math.PI * 2);
    } else if (bird.type === 1) {
      ctx.ellipse(0, 0, bird.size * 1.2, bird.size * 0.6, 0, 0, Math.PI * 2);
    } else {
      ctx.arc(0, 0, bird.size * 0.8, 0, Math.PI * 2);
    }
    ctx.fill();

    // Head
    ctx.beginPath();
    ctx.arc(bird.size * 0.7, -bird.size * 0.2, bird.size * 0.5, 0, Math.PI * 2);
    ctx.fill();

    // Beak
    ctx.fillStyle = '#FFD93D';
    ctx.beginPath();
    const beakTop = -bird.size * 0.3;
    const beakBottom = -bird.size * 0.1;
    const beakTip = bird.size * 1.4;
    const beakBase = bird.size * 1.1;
    
    if (bird.beakOpen > 0) {
      // Upper beak
      ctx.moveTo(beakBase, beakTop);
      ctx.lineTo(beakTip, beakTop - bird.beakOpen * bird.size * 0.2);
      ctx.lineTo(beakBase, beakTop + (beakBottom - beakTop) / 2);
      ctx.fill();
      
      // Lower beak
      ctx.beginPath();
      ctx.moveTo(beakBase, beakTop + (beakBottom - beakTop) / 2);
      ctx.lineTo(beakTip, beakBottom + bird.beakOpen * bird.size * 0.2);
      ctx.lineTo(beakBase, beakBottom);
      ctx.fill();
    } else {
      ctx.moveTo(beakBase, beakTop);
      ctx.lineTo(beakTip, -bird.size * 0.2);
      ctx.lineTo(beakBase, beakBottom);
      ctx.closePath();
      ctx.fill();
    }

    // Eye
    ctx.fillStyle = 'white';
    ctx.beginPath();
    ctx.arc(bird.size * 0.85, -bird.size * 0.3, bird.size * 0.15, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'black';
    ctx.beginPath();
    ctx.arc(bird.size * 0.9, -bird.size * 0.3, bird.size * 0.07, 0, Math.PI * 2);
    ctx.fill();

    // Wings
    ctx.fillStyle = bird.color;
    const wingSpread = bird.state === 'flying' ? Math.abs(Math.sin(bird.wingPhase) * bird.size) : bird.size * 0.3;
    ctx.beginPath();
    ctx.ellipse(0, -bird.size * 0.2, bird.size * 0.6, Math.max(0.1, wingSpread), 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  };

  // --- AI Processing ---

  const processResults = useCallback((
    segmentationResult: ImageSegmenterResult,
    handResult: HandLandmarkerResult,
    faceResult: FaceLandmarkerResult,
    width: number,
    height: number
  ) => {
    if (!canvasRef.current || !isActiveRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, width, height);

    // Draw Video (Background)
    if (videoRef.current) {
      ctx.save();
      ctx.scale(-1, 1);
      ctx.translate(-width, 0);
      ctx.drawImage(videoRef.current, 0, 0, width, height);
      ctx.restore();
    }

    // 1. Process Silhouette
    if (segmentationResult.confidenceMasks) {
      const mask = segmentationResult.confidenceMasks[0];
      const maskData = mask.getAsFloat32Array();
      const maskWidth = mask.width;
      const maskHeight = mask.height;

      const newEdges: Point[] = [];
      const stepX = maskWidth / 80;
      const stepY = maskHeight / 80;

      for (let y = 1; y < maskHeight - 1; y += stepY) {
        for (let x = 1; x < maskWidth - 1; x += stepX) {
          const iy = Math.floor(y);
          const ix = Math.floor(x);
          const val = maskData[iy * maskWidth + ix];

          if (val > 0.5) {
            const top = maskData[(iy - 1) * maskWidth + ix];
            const bottom = maskData[(iy + 1) * maskWidth + ix];
            const left = maskData[iy * maskWidth + (ix - 1)];
            const right = maskData[iy * maskWidth + (ix + 1)];

            if (top < 0.5 || bottom < 0.5 || left < 0.5 || right < 0.5) {
              newEdges.push({ x: width - (x / maskWidth * width), y: y / maskHeight * height });
            }
          }
        }
      }
      silhouetteEdges.current = newEdges;

      if (showMask) {
        ctx.save();
        ctx.globalAlpha = 0.3;
        ctx.fillStyle = 'cyan';
        // Simplified mask visualization
        newEdges.forEach(p => {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
          ctx.fill();
        });
        ctx.restore();
      }
    }

    // 2. Process Hands
    const newHandPoints: Point[] = [];
    if (handResult.landmarks) {
      for (const landmarks of handResult.landmarks) {
        [0, 4, 8, 12, 16, 20].forEach(idx => {
          newHandPoints.push({
            x: (1 - landmarks[idx].x) * width,
            y: landmarks[idx].y * height
          });
        });
      }
    }
    handPoints.current = newHandPoints;

    // 3. Process Face (Mouth)
    if (faceResult.faceLandmarks && faceResult.faceLandmarks.length > 0) {
      const landmarks = faceResult.faceLandmarks[0];
      const upperLip = landmarks[13];
      const lowerLip = landmarks[14];
      const faceTop = landmarks[10];
      const faceBottom = landmarks[152];

      const mouthDistance = Math.sqrt(Math.pow(upperLip.x - lowerLip.x, 2) + Math.pow(upperLip.y - lowerLip.y, 2));
      const faceHeight = Math.sqrt(Math.pow(faceTop.x - faceBottom.x, 2) + Math.pow(faceTop.y - faceBottom.y, 2));
      isMouthOpenRef.current = (mouthDistance / faceHeight) > 0.05;
    } else {
      isMouthOpenRef.current = false;
    }

    // Update and Draw Birds
    const now = Date.now();
    if (isActiveRef.current && birdsRef.current.length < MAX_BIRDS && now - lastSpawnTime.current > 2000) {
      if (silhouetteEdges.current.length > 0) {
        const newBird = createBird(width, height);
        birdsRef.current.push(newBird);
        lastSpawnTime.current = now;
        setBirdCount(birdsRef.current.length);
      }
    }

    birdsRef.current.forEach(bird => {
      // Update beak animation
      if (isMouthOpenRef.current) {
        bird.beakOpen = Math.min(1, bird.beakOpen + 0.2);
        if (!bird.isStartled) {
          bird.isStartled = true;
          bird.state = 'flying';
          const angle = Math.random() * Math.PI * 2;
          bird.targetX = bird.x + Math.cos(angle) * 1000;
          bird.targetY = bird.y + Math.sin(angle) * 1000;
        }
      } else {
        bird.beakOpen = Math.max(0, bird.beakOpen - 0.2);
        if (bird.isStartled) {
          bird.isStartled = false;
        }
      }

      const currentSpeed = bird.isStartled ? bird.speed * 3 : bird.speed;

      if (bird.state === 'flying') {
        if (!bird.isStartled) {
          if (handPoints.current.length > 0) {
            if (Math.random() < 0.05 || !bird.targetX) {
              const target = handPoints.current[Math.floor(Math.random() * handPoints.current.length)];
              bird.targetX = target.x;
              bird.targetY = target.y;
            }
          } else if (silhouetteEdges.current.length > 0) {
            if (Math.random() < 0.01 || !bird.targetX) {
              const target = silhouetteEdges.current[Math.floor(Math.random() * silhouetteEdges.current.length)];
              bird.targetX = target.x;
              bird.targetY = target.y;
            }
          }
        }

        const dx = bird.targetX - bird.x;
        const dy = bird.targetY - bird.y;
        const dist = Math.sqrt(dx * dx + dy * dy);

        if (dist < 5 && !bird.isStartled) {
          bird.state = 'perched';
          bird.x = bird.targetX;
          bird.y = bird.targetY;
        } else {
          bird.x += (dx / dist) * currentSpeed;
          bird.y += (dy / dist) * currentSpeed;
          bird.wingPhase += bird.isStartled ? 0.6 : 0.25; 
        }
      } else {
        if (silhouetteEdges.current.length > 0) {
          let isStillOnEdge = false;
          for (let i = 0; i < 30; i++) {
            const p = silhouetteEdges.current[Math.floor(Math.random() * silhouetteEdges.current.length)];
            const d = Math.sqrt(Math.pow(p.x - bird.x, 2) + Math.pow(p.y - bird.y, 2));
            if (d < 50) { 
              isStillOnEdge = true;
              break;
            }
          }
          if (!isStillOnEdge) bird.state = 'flying';
        }
      }
      drawBird(ctx, bird);
    });
  }, [showMask]);

  const takePhoto = () => {
    if (!canvasRef.current) return;
    const dataUrl = canvasRef.current.toDataURL('image/png');
    setPhotos(prev => [dataUrl, ...prev].slice(0, 12)); // Keep last 12 photos
    setShowGallery(true);
  };

  const downloadPhoto = (dataUrl: string) => {
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `bird-interaction-${Date.now()}.png`;
    link.click();
  };

  const deletePhoto = (index: number) => {
    setPhotos(prev => prev.filter((_, i) => i !== index));
  };

  const startInteraction = async () => {
    setIsLoading(true);
    setError(null);
    try {
      console.log("Requesting camera access...");
      const stream = await navigator.mediaDevices.getUserMedia({ 
        video: { 
          width: { ideal: 1280 }, 
          height: { ideal: 720 },
          facingMode: "user"
        } 
      });
      
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await new Promise((resolve) => {
          if (videoRef.current) {
            videoRef.current.onloadedmetadata = () => resolve(true);
          }
        });
        await videoRef.current.play();
      }

      console.log("Initializing MediaPipe Vision Tasks...");
      const vision = await FilesetResolver.forVisionTasks(
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm"
      );

      const segmenter = await ImageSegmenter.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite",
          delegate: "GPU"
        },
        runningMode: "VIDEO",
        outputConfidenceMasks: true
      });

      const handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task",
          delegate: "GPU"
        },
        runningMode: "VIDEO",
        numHands: 2
      });

      const faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task",
          delegate: "GPU"
        },
        runningMode: "VIDEO",
        outputFaceBlendshapes: true
      });

      segmenterRef.current = segmenter;
      handLandmarkerRef.current = handLandmarker;
      faceLandmarkerRef.current = faceLandmarker;

      isActiveRef.current = true;
      setIsActive(true);
      lastSpawnTime.current = Date.now() + 1000;

      const runAI = async () => {
        if (!isActiveRef.current || !videoRef.current || !canvasRef.current) return;
        
        const video = videoRef.current;
        const now = performance.now();
        
        if (video.readyState >= 2) {
          try {
            const [segmentationResult, handResult, faceResult] = await Promise.all([
              segmenterRef.current!.segmentForVideo(video, now),
              handLandmarkerRef.current!.detectForVideo(video, now),
              faceLandmarkerRef.current!.detectForVideo(video, now)
            ]);

            processResults(segmentationResult, handResult, faceResult, canvasRef.current.width, canvasRef.current.height);
          } catch (e) {
            console.error("AI processing error:", e);
          }
        }
        requestRef.current = requestAnimationFrame(runAI);
      };

      requestRef.current = requestAnimationFrame(runAI);
    } catch (err) {
      console.error("Initialization error:", err);
      if (err instanceof Error && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        setError("摄像头权限被拒绝。由于应用运行在预览窗口中，浏览器可能会拦截权限请求。请点击右上角的图标在【新标签页】中打开此应用。");
      } else {
        setError("无法初始化 AI 模型。请尝试刷新页面或在新标签页中打开。");
      }
    } finally {
      setIsLoading(false);
    }
  };

  const stopInteraction = () => {
    isActiveRef.current = false;
    setIsActive(false);
    if (requestRef.current) cancelAnimationFrame(requestRef.current);
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach(track => track.stop());
      videoRef.current.srcObject = null;
    }
    segmenterRef.current?.close();
    handLandmarkerRef.current?.close();
    faceLandmarkerRef.current?.close();
    segmenterRef.current = null;
    handLandmarkerRef.current = null;
    faceLandmarkerRef.current = null;
    birdsRef.current = [];
    handPoints.current = [];
    isMouthOpenRef.current = false;
    setBirdCount(0);
  };

  useEffect(() => {
    return () => {
      stopInteraction();
    };
  }, []);

  return (
    <div className="fixed inset-0 bg-[#0a0502] text-white font-sans overflow-hidden select-none">
      {/* Immersive Background Atmosphere */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-emerald-500/10 blur-[120px] rounded-full animate-pulse" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-blue-500/10 blur-[120px] rounded-full animate-pulse" style={{ animationDelay: '2s' }} />
      </div>

      {/* Main Interaction Layer */}
      <div className="absolute inset-0 z-0">
        <video
          ref={videoRef}
          className="hidden"
          playsInline
          muted
        />
        <canvas
          ref={canvasRef}
          width={1280}
          height={720}
          className="w-full h-full object-cover opacity-90 transition-opacity duration-1000"
          style={{ opacity: isActive ? 1 : 0.3 }}
        />
      </div>

      {/* UI Overlay */}
      <div className="absolute inset-0 z-10 flex flex-col pointer-events-none">
        {/* Top Header */}
        <header className="p-6 flex justify-between items-start pointer-events-auto">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2 text-emerald-400">
              <BirdIcon className="w-8 h-8" />
              灵动之影
            </h1>
            <p className="text-xs text-white/40 font-medium uppercase tracking-widest">
              Immersive Nature Interaction
            </p>
          </div>

          <div className="flex items-center gap-3">
            {isActive && (
              <div className="bg-white/5 backdrop-blur-xl border border-white/10 px-4 py-2 rounded-2xl flex items-center gap-3">
                <div className="flex -space-x-1.5">
                  {BIRD_COLORS.slice(0, 3).map((c, i) => (
                    <div key={i} className="w-2.5 h-2.5 rounded-full border border-black/20" style={{ backgroundColor: c }} />
                  ))}
                </div>
                <span className="text-xs font-bold tracking-wider text-white/80">
                  {birdCount} BIRDS ACTIVE
                </span>
              </div>
            )}
          </div>
        </header>

        {/* Center Prompt */}
        <AnimatePresence>
          {!isActive && !isLoading && (
            <motion.div 
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 1.1 }}
              className="flex-1 flex flex-col items-center justify-center pointer-events-auto"
            >
              <div className="bg-white/5 backdrop-blur-2xl border border-white/10 p-12 rounded-[40px] flex flex-col items-center text-center max-w-lg mx-6">
                <div className="w-20 h-20 bg-emerald-500/20 rounded-full flex items-center justify-center text-emerald-400 mb-8">
                  <Camera className="w-10 h-10" />
                </div>
                <h2 className="text-3xl font-bold mb-4">开启自然之旅</h2>
                <p className="text-white/60 mb-10 leading-relaxed">
                  我们将使用 AI 识别您的轮廓。请确保光线充足，让自然的精灵停落在您的指尖。
                </p>
                <button
                  onClick={startInteraction}
                  className="group relative px-10 py-4 bg-emerald-500 hover:bg-emerald-400 text-black font-bold rounded-2xl transition-all shadow-[0_0_40px_rgba(16,185,129,0.3)]"
                >
                  立即开始
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Loading State */}
        <AnimatePresence>
          {isLoading && (
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="flex-1 flex flex-col items-center justify-center"
            >
              <RefreshCw className="w-12 h-12 text-emerald-400 animate-spin mb-6" />
              <p className="text-lg font-medium tracking-widest text-white/60 uppercase">Initializing AI...</p>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Error State */}
        <AnimatePresence>
          {error && (
            <motion.div 
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex-1 flex flex-col items-center justify-center p-6 text-center pointer-events-auto"
            >
              <div className="bg-red-500/10 backdrop-blur-xl border border-red-500/20 p-10 rounded-[40px] max-w-md">
                <Info className="w-12 h-12 text-red-400 mx-auto mb-6" />
                <h3 className="text-xl font-bold text-red-400 mb-4">初始化失败</h3>
                <p className="text-white/60 mb-8 text-sm leading-relaxed">{error}</p>
                <div className="flex gap-4 justify-center">
                  <button
                    onClick={() => window.location.reload()}
                    className="px-6 py-3 bg-white/10 hover:bg-white/20 rounded-xl font-bold transition-colors"
                  >
                    重试
                  </button>
                  {isIframe && (
                    <a
                      href={window.location.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-6 py-3 bg-red-500 text-white rounded-xl font-bold flex items-center gap-2 hover:bg-red-400 transition-colors"
                    >
                      <ExternalLink className="w-4 h-4" />
                      新标签页
                    </a>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Floating Controls (Right Side) */}
        {isActive && (
          <div className="absolute right-6 top-1/2 -translate-y-1/2 flex flex-col gap-4 pointer-events-auto">
            <button
              onClick={takePhoto}
              className="p-4 bg-white/10 backdrop-blur-xl border border-white/10 text-white rounded-2xl hover:bg-white/20 transition-all group"
              title="捕捉瞬间"
            >
              <Camera className="w-6 h-6 group-active:scale-90 transition-transform" />
            </button>
            <button
              onClick={() => setShowGallery(!showGallery)}
              className={cn(
                "p-4 backdrop-blur-xl border transition-all relative",
                showGallery ? "bg-emerald-500 text-black border-emerald-400" : "bg-white/10 text-white border-white/10 hover:bg-white/20"
              )}
              style={{ borderRadius: '1rem' }}
              title="查看相册"
            >
              <ImageIcon className="w-6 h-6" />
              {photos.length > 0 && !showGallery && (
                <span className="absolute -top-1 -right-1 w-4 h-4 bg-red-500 rounded-full text-[10px] flex items-center justify-center font-bold">
                  {photos.length}
                </span>
              )}
            </button>
            <div className="w-px h-8 bg-white/10 mx-auto my-2" />
            <button
              onClick={() => setShowMask(!showMask)}
              className={cn(
                "p-4 backdrop-blur-xl border transition-all",
                showMask ? "bg-blue-500 text-white border-blue-400" : "bg-white/10 text-white border-white/10 hover:bg-white/20"
              )}
              style={{ borderRadius: '1rem' }}
              title="调试模式"
            >
              <Settings2 className="w-6 h-6" />
            </button>
            <button
              onClick={stopInteraction}
              className="p-4 bg-red-500/20 backdrop-blur-xl border border-red-500/30 text-red-400 hover:bg-red-500 hover:text-white rounded-2xl transition-all"
              title="结束体验"
            >
              <RefreshCw className="w-6 h-6" />
            </button>
          </div>
        )}

        {/* Bottom Gallery (Remaining Photos) */}
        <AnimatePresence>
          {showGallery && photos.length > 0 && (
            <motion.div
              initial={{ y: 100, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 100, opacity: 0 }}
              className="absolute bottom-0 left-0 right-0 p-6 pointer-events-auto"
            >
              <div className="bg-black/60 backdrop-blur-3xl border border-white/10 rounded-[32px] p-4 overflow-hidden">
                <div className="flex items-center justify-between mb-4 px-2">
                  <h3 className="text-sm font-bold tracking-widest uppercase text-white/40 flex items-center gap-2">
                    <ImageIcon className="w-4 h-4" />
                    Captured Moments
                  </h3>
                  <button onClick={() => setShowGallery(false)} className="p-1 hover:bg-white/10 rounded-full transition-colors">
                    <X className="w-5 h-5 text-white/40" />
                  </button>
                </div>
                <div className="flex gap-4 overflow-x-auto pb-2 scrollbar-hide snap-x">
                  {photos.map((photo, idx) => (
                    <motion.div 
                      key={idx}
                      layoutId={`photo-${idx}`}
                      className="relative flex-shrink-0 w-48 aspect-video rounded-xl overflow-hidden border border-white/10 group snap-start"
                    >
                      <img src={photo} alt={`Captured moment ${idx}`} className="w-full h-full object-cover" />
                      <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-3">
                        <button 
                          onClick={() => downloadPhoto(photo)}
                          className="p-2 bg-white/20 hover:bg-white/40 rounded-lg transition-colors"
                        >
                          <Download className="w-4 h-4" />
                        </button>
                        <button 
                          onClick={() => deletePhoto(idx)}
                          className="p-2 bg-red-500/40 hover:bg-red-500/60 rounded-lg transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </motion.div>
                  ))}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Interaction Tips (Floating Bottom Left) */}
      {isActive && !showGallery && (
        <div className="absolute bottom-8 left-8 z-20 flex flex-col gap-3 pointer-events-none">
          {[
            { icon: <Hand className="w-4 h-4" />, text: "伸出手掌吸引小鸟" },
            { icon: <BirdIcon className="w-4 h-4" />, text: "张开嘴巴惊吓小鸟" },
            { icon: <Info className="w-4 h-4" />, text: "保持静止让它们栖息" }
          ].map((tip, i) => (
            <motion.div
              key={i}
              initial={{ x: -20, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              transition={{ delay: 1 + i * 0.2 }}
              className="flex items-center gap-3 bg-white/5 backdrop-blur-md border border-white/10 px-4 py-2 rounded-full text-xs font-medium text-white/60"
            >
              <span className="text-emerald-400">{tip.icon}</span>
              {tip.text}
            </motion.div>
          ))}
        </div>
      )}
    </div>
  );
}
