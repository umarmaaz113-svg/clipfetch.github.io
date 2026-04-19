import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import axios from 'axios';
import archiver from 'archiver';
import fs from 'fs';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API Route: Videos (Pexels + Pixabay)
  app.get('/api/videos', async (req, res) => {
    const { query, per_page = '10', page = '1', orientation = 'all' } = req.query;
    
    if (!query) {
      return res.status(400).json({ error: 'Search query is required' });
    }

    const pexelsKey = process.env.PEXELS_API_KEY;
    const pixabayKey = process.env.PIXABAY_API_KEY;

    if (!pexelsKey && !pixabayKey) {
      console.warn('WARNING: Running without API keys. Results will be empty.');
      return res.json([]);
    }

    try {
      // Map orientations
      let pexelsOrientation = '';
      if (['landscape', 'portrait', 'square'].includes(orientation as string)) {
        pexelsOrientation = orientation as string;
      }

      let pixabayOrientation = 'all';
      if (orientation === 'landscape') pixabayOrientation = 'horizontal';
      if (orientation === 'portrait') pixabayOrientation = 'vertical';

      const pexelsUrl = `https://api.pexels.com/videos/search?query=${query}&per_page=${per_page}&page=${page}${pexelsOrientation ? `&orientation=${pexelsOrientation}` : ''}`;
      const pixabayUrl = `https://pixabay.com/api/videos/?key=${pixabayKey}&q=${query}&per_page=${per_page}&page=${page}&orientation=${pixabayOrientation}`;

      const pexelsPromise = pexelsKey 
        ? axios.get(pexelsUrl, {
            headers: { Authorization: pexelsKey },
            timeout: 8000
          }).catch(e => { console.error('Pexels error:', e.message); return null; })
        : Promise.resolve(null);

      const pixabayPromise = pixabayKey
        ? axios.get(pixabayUrl, { timeout: 8000 })
          .catch(e => { console.error('Pixabay error:', e.message); return null; })
        : Promise.resolve(null);

      const [pexelsRes, pixabayRes] = await Promise.all([pexelsPromise, pixabayPromise]);

      const results: any[] = [];

      if (pexelsRes?.data?.videos) {
        results.push(...pexelsRes.data.videos.map((v: any) => ({
          id: `pexels-${v.id}`,
          source: 'pexels',
          url: v.video_files[0]?.link,
          thumbnail: v.image,
          duration: v.duration,
          width: v.width,
          height: v.height,
          user: v.user.name,
          user_url: v.user.url
        })));
      }

      if (pixabayRes?.data?.hits) {
        results.push(...pixabayRes.data.hits.map((v: any) => {
          // Identify if it's a Vimeo hosted clip (numeric picture_id) or Pixabay native
          const isVimeo = v.picture_id && /^\d+$/.test(v.picture_id);
          let thumbnail = null;

          if (isVimeo) {
            thumbnail = `https://i.vimeocdn.com/video/${v.picture_id}_640x360.jpg`;
          }
          
          return {
            id: `pixabay-${v.id}`,
            source: 'pixabay',
            url: v.videos?.medium?.url || v.videos?.large?.url || v.videos?.tiny?.url,
            thumbnail: thumbnail,
            duration: v.duration,
            width: v.width,
            height: v.height,
            user: v.user,
            user_url: `https://pixabay.com/users/${v.user}-${v.user_id}/`
          };
        }));
      }

      // Interleave results or just concat
      res.json(results.slice(0, parseInt(per_page as string) * 2));
    } catch (error: any) {
      console.error('Search error:', error);
      res.status(500).json({ error: 'Failed to fetch videos' });
    }
  });

  // API Route: Bundle Zip
  app.post('/api/bundle', async (req, res) => {
    const { urls, filename = 'clips.zip' } = req.body;

    if (!urls || !Array.isArray(urls)) {
      return res.status(400).json({ error: 'Invalid URLs' });
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename=${filename}`);

    // Video files are already compressed. Using DEFLATE (level 9) burns CPU and slows down bundling massively.
    // 'store: true' simply packages the files into a ZIP without re-compressing them, making it near-instant.
    const archive = archiver('zip', { store: true });

    archive.on('error', (err) => {
      console.error('Archiver error:', err);
      res.status(500).send({ error: err.message });
    });

    archive.pipe(res);

    try {
      // Initiate all requests concurrently to avoid sequential round-trip delays
      const streamPromises = urls.map((url, i) => {
        return axios({
          url,
          method: 'GET',
          responseType: 'stream',
          timeout: 10000
        }).then(response => {
          const ext = url.split('.').pop()?.split('?')[0] || 'mp4';
          return { stream: response.data, name: `clip-${i + 1}.${ext}` };
        }).catch(clipErr => {
          console.error(`Skipping failed clip download: ${url}`, clipErr.message);
          return null;
        });
      });

      // Wait for all streams to be ready, then append them
      const streams = await Promise.all(streamPromises);
      for (const item of streams) {
        if (item) {
          archive.append(item.stream, { name: item.name });
        }
      }

      await archive.finalize();
    } catch (error: any) {
      console.error('Bundling error:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to bundle videos' });
      }
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
