import * as React from 'react';

import type {
  BehaviorBinding,
  FieldLayoutObject,
  LayoutObject,
  PortalLayoutObject
} from '@fmweb/shared';

import type { ToolDragPayload } from './toolDragPayload';

/**
 * The Inspector pane: everything the right-hand column renders for the current selection.
 * It owns no state — App passes the selection it derives and the handlers that change it — so
 * every guard that decides whether an editor opens still lives in App, next to that state.
 */
export interface RightPaneProps {
  addPortalColumn: (fieldName: string) => void;
  fieldChoices: string[];
  handlePortalColumnDragStart: (event: React.DragEvent<HTMLElement>, columnId: string) => void;
  handlePortalColumnDrop: (event: React.DragEvent<HTMLElement>, targetColumnId?: string) => void;
  handleToolDragStart: (event: React.DragEvent<HTMLElement>, payload: ToolDragPayload) => void;
  movePortalColumn: (columnId: string, direction: 'up' | 'down') => void;
  portalFieldChoices: string[];
  removePortalColumn: (columnId: string) => void;
  scriptChoices: string[];
  scripts: string[];
  selectedIds: string[];
  setSingleSelectedBehaviorType: (value: string) => void;
  singleSelectedBehavior: BehaviorBinding | undefined;
  singleSelectedField: FieldLayoutObject | undefined;
  singleSelectedObject: LayoutObject | undefined;
  singleSelectedPortal: PortalLayoutObject | undefined;
  triggerBehaviorPreview: () => void;
  updatePortalColumn: (columnId: string, updates: Partial<PortalLayoutObject['columns'][number]>, label?: string) => void;
  updateSingleSelectedBehavior: (updates: Partial<BehaviorBinding>, label?: string) => void;
  updateSingleSelectedField: (updates: Partial<Pick<FieldLayoutObject, 'fmFieldName' | 'displayType' | 'format' | 'labelPosition' | 'required' | 'label'>>) => void;
  updateSingleSelectedName: (name: string) => void;
  updateSingleSelectedPortal: (updates: Partial<Pick<PortalLayoutObject, 'relatedContext' | 'rowCount' | 'scroll' | 'selectableRows'>>) => void;
}

export function RightPane({
  addPortalColumn,
  fieldChoices,
  handlePortalColumnDragStart,
  handlePortalColumnDrop,
  handleToolDragStart,
  movePortalColumn,
  portalFieldChoices,
  removePortalColumn,
  scriptChoices,
  scripts,
  selectedIds,
  setSingleSelectedBehaviorType,
  singleSelectedBehavior,
  singleSelectedField,
  singleSelectedObject,
  singleSelectedPortal,
  triggerBehaviorPreview,
  updatePortalColumn,
  updateSingleSelectedBehavior,
  updateSingleSelectedField,
  updateSingleSelectedName,
  updateSingleSelectedPortal
}: RightPaneProps): React.JSX.Element {
  return (
    <aside className="pane right-pane">
      <h2>Inspector</h2>
      {singleSelectedObject ? (
        <div className="inspector-field">
          <label>Name</label>
          <ObjectNameInput
            key={singleSelectedObject.id}
            name={singleSelectedObject.name}
            onCommit={updateSingleSelectedName}
          />
          <div className="inspector-grid">
            <span>X: {singleSelectedObject.x}</span>
            <span>Y: {singleSelectedObject.y}</span>
            <span>W: {singleSelectedObject.width}</span>
            <span>H: {singleSelectedObject.height}</span>
            <span>Z: {singleSelectedObject.zIndex}</span>
          </div>
          {singleSelectedField ? (
            <>
              <label>FM Field</label>
              <select
                aria-label="FM Field Name"
                value={singleSelectedField.fmFieldName}
                onChange={(event) => updateSingleSelectedField({ fmFieldName: event.target.value })}
              >
                {fieldChoices.map((field) => (
                  <option key={field} value={field}>
                    {field}
                  </option>
                ))}
              </select>

              <label>Display Type</label>
              <select
                aria-label="Display Type"
                value={singleSelectedField.displayType}
                onChange={(event) =>
                  updateSingleSelectedField({
                    displayType: event.target.value as FieldLayoutObject['displayType']
                  })
                }
              >
                <option value="editBox">edit box</option>
                <option value="dropdown">dropdown</option>
                <option value="checkbox">checkbox</option>
                <option value="radio">radio</option>
              </select>

              <label>Format</label>
              <select
                aria-label="Field Format"
                value={singleSelectedField.format}
                onChange={(event) =>
                  updateSingleSelectedField({
                    format: event.target.value as FieldLayoutObject['format']
                  })
                }
              >
                <option value="text">text</option>
                <option value="number">number</option>
                <option value="date">date</option>
              </select>

              <label>Label Position</label>
              <select
                aria-label="Label Position"
                value={singleSelectedField.labelPosition}
                onChange={(event) =>
                  updateSingleSelectedField({
                    labelPosition: event.target.value as FieldLayoutObject['labelPosition']
                  })
                }
              >
                <option value="top">top</option>
                <option value="left">left</option>
                <option value="right">right</option>
                <option value="none">none</option>
              </select>

              <label>Label</label>
              <input
                type="text"
                aria-label="Field Label"
                value={singleSelectedField.label ?? ''}
                onChange={(event) =>
                  updateSingleSelectedField({
                    label: event.target.value.trim().length > 0 ? event.target.value : undefined
                  })
                }
              />

              <label className="inspector-check">
                <input
                  type="checkbox"
                  aria-label="Required Indicator"
                  checked={singleSelectedField.required}
                  onChange={(event) => updateSingleSelectedField({ required: event.target.checked })}
                />
                Required indicator
              </label>
            </>
          ) : null}
          {singleSelectedPortal ? (
            <>
              <label>Related Context</label>
              <input
                type="text"
                aria-label="Portal Related Context"
                value={singleSelectedPortal.relatedContext}
                onChange={(event) => updateSingleSelectedPortal({ relatedContext: event.target.value })}
              />

              <label>Design Row Count</label>
              <input
                type="number"
                min={1}
                max={500}
                aria-label="Portal Row Count"
                value={singleSelectedPortal.rowCount}
                onChange={(event) =>
                  updateSingleSelectedPortal({
                    rowCount: clampInt(Number.parseInt(event.target.value, 10), 1, 500, singleSelectedPortal.rowCount)
                  })
                }
              />

              <label className="inspector-check">
                <input
                  type="checkbox"
                  aria-label="Portal Scroll"
                  checked={singleSelectedPortal.scroll}
                  onChange={(event) => updateSingleSelectedPortal({ scroll: event.target.checked })}
                />
                Scroll enabled
              </label>

              <label className="inspector-check">
                <input
                  type="checkbox"
                  aria-label="Portal Selectable Rows"
                  checked={singleSelectedPortal.selectableRows}
                  onChange={(event) => updateSingleSelectedPortal({ selectableRows: event.target.checked })}
                />
                Selectable rows
              </label>

              <label>Portal Column Editor</label>
              <div className="portal-column-editor">
                <div
                  className="portal-column-dropzone"
                  data-portal-dropzone="true"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => handlePortalColumnDrop(event)}
                >
                  Drag field chips here to add columns
                </div>

                <div className="portal-field-bank">
                  {portalFieldChoices.map((field) => (
                    <button
                      key={field}
                      type="button"
                      className="portal-field-chip"
                      draggable
                      onClick={() => addPortalColumn(field)}
                      onDragStart={(event) => handleToolDragStart(event, { type: 'field', fieldName: field })}
                    >
                      {field}
                    </button>
                  ))}
                  {portalFieldChoices.length === 0 ? (
                    <p className="muted">Sync metadata to add portal columns from fields.</p>
                  ) : null}
                </div>

                <ul className="portal-column-list">
                  {singleSelectedPortal.columns.map((column, index) => (
                    <li
                      key={column.id}
                      className="portal-column-row"
                      draggable
                      onDragStart={(event) => handlePortalColumnDragStart(event, column.id)}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => handlePortalColumnDrop(event, column.id)}
                    >
                      <div className="portal-column-main">
                        <strong>{column.label}</strong>
                        <span>{column.fmFieldName}</span>
                      </div>
                      <input
                        type="number"
                        aria-label={`Portal Column Width ${column.fmFieldName}`}
                        min={60}
                        max={600}
                        value={column.width}
                        onChange={(event) =>
                          updatePortalColumn(column.id, {
                            width: clampInt(Number.parseInt(event.target.value, 10), 60, 600, column.width)
                          })
                        }
                      />
                      <div className="portal-column-actions">
                        <button
                          type="button"
                          aria-label={`Move ${column.fmFieldName} up`}
                          disabled={index === 0}
                          onClick={() => movePortalColumn(column.id, 'up')}
                        >
                          Up
                        </button>
                        <button
                          type="button"
                          aria-label={`Move ${column.fmFieldName} down`}
                          disabled={index === singleSelectedPortal.columns.length - 1}
                          onClick={() => movePortalColumn(column.id, 'down')}
                        >
                          Down
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove ${column.fmFieldName}`}
                          onClick={() => removePortalColumn(column.id)}
                        >
                          Remove
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          ) : null}

          <label>Behavior Action</label>
          <select
            aria-label="Behavior Type"
            value={singleSelectedBehavior?.type ?? ''}
            onChange={(event) => setSingleSelectedBehaviorType(event.target.value)}
          >
            <option value="">none</option>
            <option value="runScript">Run FileMaker Script</option>
            <option value="goToWebLayout">Go to Layout (web)</option>
            <option value="goToFmLayout">Go to FM Layout</option>
            <option value="openUrl">Open URL</option>
            <option value="showDialog">Show Dialog</option>
          </select>

          {singleSelectedBehavior?.type === 'runScript' ? (
            <>
              <label>Script Name</label>
              {scriptChoices.length > 0 ? (
                <select
                  aria-label="Behavior Script Name"
                  value={singleSelectedBehavior.scriptName ?? scriptChoices[0]}
                  onChange={(event) =>
                    updateSingleSelectedBehavior({
                      scriptName: event.target.value
                    })
                  }
                >
                  {scriptChoices.map((script) => (
                    <option key={script} value={script}>
                      {script}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  aria-label="Behavior Script Name"
                  value={singleSelectedBehavior.scriptName ?? ''}
                  onChange={(event) =>
                    updateSingleSelectedBehavior({
                      scriptName: event.target.value.trim().length > 0 ? event.target.value : undefined
                    })
                  }
                />
              )}
              <label>Script Parameter</label>
              <input
                type="text"
                aria-label="Behavior Script Parameter"
                value={singleSelectedBehavior.parameter ?? ''}
                onChange={(event) =>
                  updateSingleSelectedBehavior({
                    parameter: event.target.value.length > 0 ? event.target.value : undefined
                  })
                }
              />
            </>
          ) : null}

          {singleSelectedBehavior?.type === 'goToWebLayout' ? (
            <>
              <label>Target Web Layout ID</label>
              <input
                type="text"
                aria-label="Behavior Target Web Layout ID"
                value={singleSelectedBehavior.targetLayoutId ?? ''}
                onChange={(event) =>
                  updateSingleSelectedBehavior({
                    targetLayoutId: event.target.value.trim().length > 0 ? event.target.value : undefined
                  })
                }
              />
              <label>Navigation Parameter</label>
              <input
                type="text"
                aria-label="Behavior Navigation Parameter"
                value={singleSelectedBehavior.parameter ?? ''}
                onChange={(event) =>
                  updateSingleSelectedBehavior({
                    parameter: event.target.value.length > 0 ? event.target.value : undefined
                  })
                }
              />
            </>
          ) : null}

          {singleSelectedBehavior?.type === 'goToFmLayout' ? (
            <>
              <label>Target FM Layout Name</label>
              <input
                type="text"
                aria-label="Behavior Target FM Layout Name"
                value={singleSelectedBehavior.targetFmLayoutName ?? ''}
                onChange={(event) =>
                  updateSingleSelectedBehavior({
                    targetFmLayoutName:
                      event.target.value.trim().length > 0 ? event.target.value : undefined
                  })
                }
              />
              <label>Navigation Parameter</label>
              <input
                type="text"
                aria-label="Behavior Navigation Parameter"
                value={singleSelectedBehavior.parameter ?? ''}
                onChange={(event) =>
                  updateSingleSelectedBehavior({
                    parameter: event.target.value.length > 0 ? event.target.value : undefined
                  })
                }
              />
            </>
          ) : null}

          {singleSelectedBehavior?.type === 'openUrl' ? (
            <>
              <label>URL</label>
              <input
                type="text"
                aria-label="Behavior URL"
                value={singleSelectedBehavior.url ?? ''}
                onChange={(event) =>
                  updateSingleSelectedBehavior({
                    url: event.target.value.trim().length > 0 ? event.target.value : undefined
                  })
                }
              />
            </>
          ) : null}

          {singleSelectedBehavior?.type === 'showDialog' ? (
            <>
              <label>Dialog ID</label>
              <input
                type="text"
                aria-label="Behavior Dialog ID"
                value={singleSelectedBehavior.dialogId ?? ''}
                onChange={(event) =>
                  updateSingleSelectedBehavior({
                    dialogId: event.target.value.trim().length > 0 ? event.target.value : undefined
                  })
                }
              />
              <label>Dialog Parameter</label>
              <input
                type="text"
                aria-label="Behavior Dialog Parameter"
                value={singleSelectedBehavior.parameter ?? ''}
                onChange={(event) =>
                  updateSingleSelectedBehavior({
                    parameter: event.target.value.length > 0 ? event.target.value : undefined
                  })
                }
              />
            </>
          ) : null}

          <button
            type="button"
            onClick={triggerBehaviorPreview}
            disabled={!singleSelectedBehavior?.type}
          >
            Preview Behavior
          </button>
        </div>
      ) : selectedIds.length > 1 ? (
        <p className="muted">{selectedIds.length} objects selected.</p>
      ) : (
        <p className="muted">Select an object to inspect.</p>
      )}

      <h2>Scripts</h2>
      <ul className="field-list">
        {scripts.map((script) => (
          <li key={script}>{script}</li>
        ))}
        {scripts.length === 0 ? <li className="muted">No script metadata.</li> : null}
      </ul>
    </aside>
  );
}

function ObjectNameInput({ name, onCommit }: { name: string; onCommit: (value: string) => void }): React.JSX.Element {
  const [draft, setDraft] = React.useState<string>();
  const pendingCommit = React.useRef<(() => void) | undefined>(undefined);
  const commit = () => {
    const apply = pendingCommit.current;
    pendingCommit.current = undefined;
    apply?.();
    setDraft(undefined);
  };

  React.useLayoutEffect(() => () => pendingCommit.current?.(), []);

  return (
    <input
      type="text"
      aria-label="Object Name"
      value={draft ?? name}
      onChange={(event) => {
        const value = event.target.value;
        pendingCommit.current = () => onCommit(value);
        setDraft(value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) commit();
      }}
    />
  );
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }

  const rounded = Math.round(value);
  return Math.max(min, Math.min(max, rounded));
}
