// Sözleşme sayfasının yanıtı (03 §7.6): saklanan örnek DEĞİŞMEZ; işletme sonradan kalem çıkardıysa bu ayrıca bildirilir.

import type { z } from 'zod';
import { orderContractResponseSchema } from '../legal/order-contract';
import { itemsChangeSchema } from './item-reduction';

export const orderContractViewSchema = orderContractResponseSchema.extend({ itemsChange: itemsChangeSchema.nullable().optional() });
export type OrderContractView = z.infer<typeof orderContractViewSchema>;
