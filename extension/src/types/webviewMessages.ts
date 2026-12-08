export interface WebviewMessageEnvelope<TType extends string = string> {
  type: TType;
  payload?: unknown;
}
