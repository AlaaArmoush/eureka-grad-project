// Drawings shared between equal things: a Graphics that shows one of them, and keeps it until nothing has shown it for a while.
import { Graphics, GraphicsContext } from "pixi.js";
import { paintPieces, type Piece } from "./art/pieces.js";

interface Drawing {
  readonly context: GraphicsContext;
  users: number;
}

// Unused drawings kept for when a body turns back to an angle or the zoom returns.
const KEPT = 600;
const drawings = new Map<string, Drawing>();
// In the order they fell out of use.
const unused = new Set<string>();
const nothing = new GraphicsContext();

function take(key: string, make: () => Piece[]): GraphicsContext {
  let drawing = drawings.get(key);

  if (drawing === undefined) {
    const context = new GraphicsContext();
    // Drawn from its own buffers, so turning bodies change pictures without Pixi listing the whole layer again.
    context.batchMode = "no-batch";
    paintPieces(context, make());
    drawing = { context, users: 0 };
    drawings.set(key, drawing);
  }

  drawing.users += 1;
  unused.delete(key);
  return drawing.context;
}

function release(key: string): void {
  const drawing = drawings.get(key);

  if (drawing === undefined || (drawing.users -= 1) > 0) {
    return;
  }

  unused.add(key);

  for (const oldest of unused) {
    if (unused.size <= KEPT) {
      break;
    }

    unused.delete(oldest);
    drawings.get(oldest)?.context.destroy();
    drawings.delete(oldest);
  }
}

export class SharedDrawing extends Graphics {
  private key: string | undefined;

  constructor() {
    super({ context: nothing, eventMode: "none" });
  }

  show(key: string, make: () => Piece[]): void {
    if (key === this.key) {
      return;
    }

    const previous = this.key;
    this.context = take(key, make);
    this.key = key;

    if (previous !== undefined) {
      release(previous);
    }
  }

  // The context is shared, so it is never destroyed with this.
  override destroy(): void {
    if (this.key !== undefined) {
      release(this.key);
      this.key = undefined;
    }

    super.destroy(false);
  }
}
