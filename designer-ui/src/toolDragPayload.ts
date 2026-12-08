import type { LayoutObject } from '@fmweb/shared';

/** What a dragged tool tile carries from the palette to the canvas. */
export interface ToolDragPayload {
  type: LayoutObject['type'];
  fieldName?: string;
}
