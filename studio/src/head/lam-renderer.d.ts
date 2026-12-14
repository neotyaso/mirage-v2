declare module "gaussian-splat-renderer-for-lam/build/gaussian-splat-renderer-for-lam.module.js" {
  export type LamChatState = "Idle" | "Listening" | "Thinking" | "Responding";

  export type LamExpressionData = Record<string, number>;

  export interface LamRendererOptions {
    getChatState?: () => LamChatState;
    getExpressionData?: () => LamExpressionData;
    downloadProgress?: (percent: number) => void;
    loadProgress?: (percent: number) => void;
    /** 必ず "0xRRGGBB" 形式（ライブラリ内部で parseInt(str, 16) するため） */
    backgroundColor?: string;
    /** 0 = 透過、1 = 不透明 */
    alpha?: number;
  }

  export class GaussianSplatRenderer {
    static getInstance(
      container: HTMLElement,
      assetPath: string,
      options?: LamRendererOptions,
    ): Promise<GaussianSplatRenderer | undefined>;

    viewer?: {
      camera?: {
        position: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => void };
      };
      renderer?: {
        setClearColor?: (color: number, alpha?: number) => void;
      };
    };

    getCamera(): { position: { x: number; y: number; z: number } } | undefined;
    dispose(): void;
  }
}
