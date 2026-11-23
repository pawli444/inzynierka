import { request } from 'node:http';

/** Docker's containerd store reports compressed size via inspect and total local
 * disk usage via image ls. Sum the history layer sizes to measure unpacked images. */
export async function unpackedImageBytes(socketPath: string, image: string) {
  return new Promise<number>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path: '/images/' + encodeURIComponent(image) + '/history',
        signal: AbortSignal.timeout(10000),
      },
      (response) => {
        let data = '';
        response.on('data', (chunk) => {
          data += chunk;
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            if (response.statusCode !== 200)
              throw new Error('Cannot inspect unpacked image layers');
            const layers: { Size: number }[] = JSON.parse(data);
            if (
              !Array.isArray(layers) ||
              layers.some((layer) => !Number.isSafeInteger(layer.Size) || layer.Size < 0)
            )
              throw new Error('Invalid Docker layer sizes');
            resolve(layers.reduce((sum, layer) => sum + layer.Size, 0));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}
