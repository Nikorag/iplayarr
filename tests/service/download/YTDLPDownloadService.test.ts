import { spawn } from 'child_process';
import fs from 'fs';

import configService from '../../../server/service/configService';
import ytdlpDownloadService from '../../../server/service/download/YTDLPDownloadService';
import loggingService from '../../../server/service/loggingService';

jest.mock('child_process', () => ({
  spawn: jest.fn(),
}));
jest.mock('fs', () => ({
  rmSync: jest.fn(),
}));
jest.mock('../../../server/service/configService', () => ({
  getParameter: jest.fn(),
}));
jest.mock('../../../server/service/loggingService', () => ({
  debug: jest.fn(),
}));

describe('YTDLPDownloadService', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('download', () => {
    it('should call spawn with correct parameters', async () => {
      const pid = 'test-pid';
      const directory = '/fake/dir';
      const ytdlpExecConf = 'yt-dlp';
      const videoQualityId = '720p';
      
      (configService.getParameter as jest.Mock)
        .mockResolvedValueOnce(ytdlpExecConf)
        .mockResolvedValueOnce(videoQualityId); 

      const mockChildProcess = { stdout: { on: jest.fn() }, stderr: { on: jest.fn() } };
      (spawn as jest.Mock).mockReturnValue(mockChildProcess);

      const result = await ytdlpDownloadService.download(pid, directory);

      expect(configService.getParameter).toHaveBeenCalledWith('YTDLP_EXEC');
      expect(configService.getParameter).toHaveBeenCalledWith('VIDEO_QUALITY');
      expect(loggingService.debug).toHaveBeenCalledWith(
        pid,
        expect.stringContaining('Running command: yt-dlp')
      );
      expect(spawn).toHaveBeenCalledWith(
        'yt-dlp',
        expect.arrayContaining([
          '--progress-template',
          expect.any(String),
          '-o',
          expect.stringContaining(directory),
          expect.stringContaining(pid)
        ])
      );
      expect(result).toBe(mockChildProcess);

    });
  });

  describe('format selection', () => {
    const mockConfig = (params: Record<string, string>) => {
      (configService.getParameter as jest.Mock).mockImplementation(async (key: string) => params[key]);
      (spawn as jest.Mock).mockReturnValue({ stdout: { on: jest.fn() }, stderr: { on: jest.fn() } });
    };

    const spawnedArgs = (): string[] => (spawn as jest.Mock).mock.calls[0][1];

    it.each([
      ['mobile', 288],
      ['web', 396],
      ['sd', 540],
      ['hd', 720],
      ['fhd', 1080],
    ])('caps the height, not the width, for the %s profile', async (videoQuality, height) => {
      mockConfig({ YTDLP_EXEC: 'yt-dlp', VIDEO_QUALITY: videoQuality, OUTPUT_FORMAT: 'mkv' });

      await ytdlpDownloadService.download('test-pid', '/fake/dir');

      const args = spawnedArgs();
      expect(args[args.indexOf('-f') + 1]).toBe(`bestvideo[height<=${height}]+bestaudio`);
      expect(args.join(' ')).not.toContain('width<=');
    });

    it('merges into the configured output format', async () => {
      mockConfig({ YTDLP_EXEC: 'yt-dlp', VIDEO_QUALITY: 'hd', OUTPUT_FORMAT: 'mp4' });

      await ytdlpDownloadService.download('test-pid', '/fake/dir');

      const args = spawnedArgs();
      expect(args[args.indexOf('--merge-output-format') + 1]).toBe('mp4');
    });

    it('passes no format filter for an unknown quality profile', async () => {
      mockConfig({ YTDLP_EXEC: 'yt-dlp', VIDEO_QUALITY: 'not-a-profile', OUTPUT_FORMAT: 'mkv' });

      await ytdlpDownloadService.download('test-pid', '/fake/dir');

      expect(spawnedArgs()).not.toContain('-f');
      expect(spawnedArgs()).not.toContain('--merge-output-format');
    });

    it('keeps extra arguments from the yt-dlp executable setting ahead of the filter', async () => {
      mockConfig({ YTDLP_EXEC: 'yt-dlp --proxy http://proxy:8080', VIDEO_QUALITY: 'hd', OUTPUT_FORMAT: 'mkv' });

      await ytdlpDownloadService.download('test-pid', '/fake/dir');

      const args = spawnedArgs();
      expect(spawn).toHaveBeenCalledWith('yt-dlp', expect.any(Array));
      expect(args.slice(0, 4)).toEqual(['--proxy', 'http://proxy:8080', '-f', 'bestvideo[height<=720]+bestaudio']);
    });
  });

  describe('postProcess', () => {
    it('should remove directory if code is not 0', async () => {
      const directory = '/fake/dir';
      const code = 1;

      await ytdlpDownloadService.postProcess('some-pid', directory, code);

      expect(fs.rmSync).toHaveBeenCalledWith(directory, { recursive: true, force: true });
    });

    it('should not remove directory if code is 0', async () => {
      const directory = '/fake/dir';
      const code = 0;

      await ytdlpDownloadService.postProcess('some-pid', directory, code);

      expect(fs.rmSync).not.toHaveBeenCalled();
    });
  });
});
