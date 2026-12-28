/**
 * Gift card brands a host can pick. Listed alphabetically.
 * Colors style our own card art; no retailer logos are used.
 */
export const CARD_BRANDS = [
  { id: 'amazon', name: 'Amazon', from: '#232F3E', to: '#131A22', ink: '#FFFFFF', accent: '#FF9900' },
  { id: 'chipotle', name: 'Chipotle', from: '#A81612', to: '#7A0F0C', ink: '#FFFFFF', accent: '#F2D7B6' },
  { id: 'doordash', name: 'DoorDash', from: '#FF3008', to: '#C81F00', ink: '#FFFFFF', accent: '#FFD2C9' },
  { id: 'lego', name: 'Lego', from: '#FFD500', to: '#F5B800', ink: '#D01012', accent: '#111111' },
  { id: 'mastercard', name: 'Mastercard', from: '#2B2B2B', to: '#0D0D0D', ink: '#FFFFFF', accent: '#F79E1B' },
  { id: 'starbucks', name: 'Starbucks', from: '#00754A', to: '#1E3932', ink: '#FFFFFF', accent: '#D4E9E2' },
  { id: 'target', name: 'Target', from: '#E5002B', to: '#A8001F', ink: '#FFFFFF', accent: '#FFFFFF' },
  { id: 'visa', name: 'Visa', from: '#1A3FB0', to: '#10245F', ink: '#FFFFFF', accent: '#F7B600' },
] as const;

export type CardBrand = (typeof CARD_BRANDS)[number];

export const findCardBrand = (id: unknown): CardBrand | undefined =>
  CARD_BRANDS.find((brand) => brand.id === id);

/** What players see for a loot item. Names the card type, never its value. */
export const lootLabel = (pin?: { objectType?: string; cardBrand?: string | null }): string => {
  if (pin?.objectType !== 'giftCard') return 'Gold Coin';
  const brand = findCardBrand(pin.cardBrand);
  return brand ? `${brand.name} Gift Card` : 'Gift Card';
};

/**
 * One gift card as typed by the host: "code or claim link <tab> PIN/CVV <tab> expiry".
 * Only the first part is required.
 */
export const cardPayload = (line: string) => {
  const [code = '', pin = '', expiry = ''] = line.split('\t').map((part) => part.trim());
  return {
    ...(/^https:\/\//i.test(code) ? { claimUrl: code } : { code }),
    ...(pin && { pin }),
    ...(expiry && { notes: `Expires ${expiry}` }),
  };
};
