import { IntegrationError } from '../contract/errors.js';
import type { WorkImage } from '../contract/issues.js';
import type { LinearClient } from './client.js';
import { Q } from './queries.js';

// An image kept in Linear (the issues contract's uploadImage): Linear signs
// a URL for the file, which goes there as is; the asset's URL is what a
// description shows it with. Only people of the organization see it.
export async function uploadImage(client: LinearClient, image: WorkImage): Promise<string> {
  const data = await client.request<{
    fileUpload: { success: boolean; uploadFile: { uploadUrl: string; assetUrl: string; headers: Array<{ key: string; value: string }> } | null };
  }>('RoninUpload', Q.upload, { contentType: image.contentType, filename: image.name, size: image.data.byteLength });
  const file = data.fileUpload.uploadFile;
  if (!data.fileUpload.success || !file) throw new IntegrationError('invalid', `Linear no dio dónde subir ${image.name}`);

  const headers = Object.fromEntries([
    ['Content-Type', image.contentType],
    ['Cache-Control', 'public, max-age=31536000'],
    ...file.headers.map((h) => [h.key, h.value]),
  ]);
  await client.upload(file.uploadUrl, headers, image.data);

  return file.assetUrl;
}
