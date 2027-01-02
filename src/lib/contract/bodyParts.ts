/** Where a blow can land. The narrator reports it; nobody else knows. */
export const BODY_PARTS = ['head', 'eye', 'arm', 'hand', 'leg', 'chest', 'skin', 'mind', 'body'] as const
export type BodyPart = (typeof BODY_PARTS)[number]
