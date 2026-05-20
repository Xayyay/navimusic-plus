package nativeapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/navidrome/navidrome/conf"
	"github.com/navidrome/navidrome/log"
)

// DownloadStatus represents the state of a download job
type DownloadStatus string

const (
	StatusPending    DownloadStatus = "pending"
	StatusDownloading DownloadStatus = "downloading"
	StatusCompleted  DownloadStatus = "completed"
	StatusFailed     DownloadStatus = "failed"
)

// DownloadJob tracks a single yt-dlp download task
type DownloadJob struct {
	ID        string         `json:"id"`
	URL       string         `json:"url"`
	Title     string         `json:"title"`
	Status    DownloadStatus `json:"status"`
	Progress  string         `json:"progress"`
	Error     string         `json:"error,omitempty"`
	CreatedAt time.Time      `json:"createdAt"`
	UpdatedAt time.Time      `json:"updatedAt"`
}

// YTSearchResult is the minimal shape we return from yt-dlp --dump-json search results
type YTSearchResult struct {
	ID         string `json:"id"`
	Title      string `json:"title"`
	Duration   int    `json:"duration"`
	Uploader   string `json:"uploader"`
	ViewCount  int64  `json:"view_count"`
	Thumbnail  string `json:"thumbnail"`
	URL        string `json:"url"`
	WebpageURL string `json:"webpage_url"`
}

// ytJobStore is an in-memory store for download jobs
var ytJobStore = struct {
	sync.RWMutex
	jobs map[string]*DownloadJob
}{jobs: make(map[string]*DownloadJob)}

func (api *Router) addYouTubeRoutes(r chi.Router) {
	r.Route("/youtube", func(r chi.Router) {
		r.Get("/search", ytSearch)
		r.Post("/download", ytStartDownload)
		r.Get("/jobs", ytListJobs)
		r.Get("/jobs/{jobId}", ytGetJob)
	})
}

// ytSearch proxies a YouTube search through yt-dlp on the server side.
// Query param: q (search terms), count (default 20)
func ytSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	if q == "" {
		http.Error(w, `{"error":"missing query parameter 'q'"}`, http.StatusBadRequest)
		return
	}
	count := r.URL.Query().Get("count")
	if count == "" {
		count = "20"
	}

	ytdlp, err := findYtDlp()
	if err != nil {
		log.Error(r.Context(), "yt-dlp not found", err)
		http.Error(w, `{"error":"yt-dlp is not installed on the server"}`, http.StatusServiceUnavailable)
		return
	}

	// ytsearch<count>:<query> tells yt-dlp to search YouTube
	searchURL := fmt.Sprintf("ytsearch%s:%s", count, q)
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, ytdlp,
		"--dump-json",
		"--no-playlist",
		"--no-warnings",
		"--flat-playlist",
		searchURL,
	)
	out, err := cmd.Output()
	if err != nil {
		log.Error(r.Context(), "yt-dlp search failed", "query", q, err)
		http.Error(w, `{"error":"search failed"}`, http.StatusInternalServerError)
		return
	}

	// yt-dlp outputs one JSON object per line
	var results []YTSearchResult
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line == "" {
			continue
		}
		var raw map[string]interface{}
		if err := json.Unmarshal([]byte(line), &raw); err != nil {
			continue
		}
		res := YTSearchResult{
			ID:         strField(raw, "id"),
			Title:      strField(raw, "title"),
			Uploader:   strField(raw, "uploader"),
			Thumbnail:  strField(raw, "thumbnail"),
			WebpageURL: strField(raw, "webpage_url"),
		}
		if res.WebpageURL == "" && res.ID != "" {
			res.WebpageURL = "https://www.youtube.com/watch?v=" + res.ID
		}
		if d, ok := raw["duration"].(float64); ok {
			res.Duration = int(d)
		}
		if vc, ok := raw["view_count"].(float64); ok {
			res.ViewCount = int64(vc)
		}
		results = append(results, res)
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(results)
}

type downloadRequest struct {
	URL   string `json:"url"`
	Title string `json:"title"`
}

// ytStartDownload accepts a YouTube URL (single video or playlist) and launches
// a background yt-dlp download into the configured music folder.
func ytStartDownload(w http.ResponseWriter, r *http.Request) {
	var req downloadRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.URL == "" {
		http.Error(w, `{"error":"invalid request body, 'url' is required"}`, http.StatusBadRequest)
		return
	}

	ytdlp, err := findYtDlp()
	if err != nil {
		log.Error(r.Context(), "yt-dlp not found", err)
		http.Error(w, `{"error":"yt-dlp is not installed on the server"}`, http.StatusServiceUnavailable)
		return
	}

	destDir := ytDownloadDir()
	if err := os.MkdirAll(destDir, 0755); err != nil {
		log.Error(r.Context(), "failed to create YouTube download directory", "dir", destDir, err)
		http.Error(w, `{"error":"cannot create download directory"}`, http.StatusInternalServerError)
		return
	}

	job := &DownloadJob{
		ID:        fmt.Sprintf("%d", time.Now().UnixNano()),
		URL:       req.URL,
		Title:     req.Title,
		Status:    StatusPending,
		CreatedAt: time.Now(),
		UpdatedAt: time.Now(),
	}

	ytJobStore.Lock()
	ytJobStore.jobs[job.ID] = job
	ytJobStore.Unlock()

	go runDownload(job, ytdlp, destDir)

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(w).Encode(job)
}

func runDownload(job *DownloadJob, ytdlp, destDir string) {
	setJobStatus(job, StatusDownloading, "Starting download...")

	// Output template: for playlists creates subfolders, for singles stays flat
	outputTpl := filepath.Join(destDir, "%(playlist_title&[%(playlist_title)s]/|)s%(title)s.%(ext)s")

	cmd := exec.Command(ytdlp, //nolint:gosec
		"--extract-audio",
		"--audio-format", "mp3",
		"--audio-quality", "0",
		"--embed-thumbnail",
		"--add-metadata",
		"--no-warnings",
		"--output", outputTpl,
		job.URL,
	)

	stdout := &progressCapture{job: job, prefix: "stdout"}
	stderr := &progressCapture{job: job, prefix: "stderr"}
	cmd.Stdout = stdout
	cmd.Stderr = stderr

	err := cmd.Run()
	if err != nil {
		log.Error(context.Background(), "yt-dlp download failed", "url", job.URL, err)
		setJobStatus(job, StatusFailed, err.Error())
		return
	}
	setJobStatus(job, StatusCompleted, "Download complete")
}

func setJobStatus(job *DownloadJob, status DownloadStatus, progress string) {
	ytJobStore.Lock()
	defer ytJobStore.Unlock()
	job.Status = status
	job.Progress = progress
	job.UpdatedAt = time.Now()
	if status == StatusFailed {
		job.Error = progress
	}
}

// progressCapture captures yt-dlp output and updates job progress
type progressCapture struct {
	job    *DownloadJob
	prefix string
	buf    []byte
}

func (p *progressCapture) Write(data []byte) (int, error) {
	p.buf = append(p.buf, data...)
	lines := strings.Split(string(p.buf), "\n")
	p.buf = []byte(lines[len(lines)-1])
	for _, line := range lines[:len(lines)-1] {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		log.Trace(context.Background(), "yt-dlp output", "prefix", p.prefix, "line", line)
		ytJobStore.Lock()
		p.job.Progress = line
		p.job.UpdatedAt = time.Now()
		ytJobStore.Unlock()
	}
	return len(data), nil
}

// ytListJobs returns all known download jobs
func ytListJobs(w http.ResponseWriter, r *http.Request) {
	ytJobStore.RLock()
	jobs := make([]*DownloadJob, 0, len(ytJobStore.jobs))
	for _, j := range ytJobStore.jobs {
		jobs = append(jobs, j)
	}
	ytJobStore.RUnlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(jobs)
}

// ytGetJob returns the status of a single download job
func ytGetJob(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "jobId")
	ytJobStore.RLock()
	job, ok := ytJobStore.jobs[id]
	ytJobStore.RUnlock()
	if !ok {
		http.Error(w, `{"error":"job not found"}`, http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(job)
}

// findYtDlp locates the yt-dlp binary. Checks config override first, then PATH.
func findYtDlp() (string, error) {
	if conf.Server.YtDlpPath != "" {
		if _, err := os.Stat(conf.Server.YtDlpPath); err == nil {
			return conf.Server.YtDlpPath, nil
		}
	}
	path, err := exec.LookPath("yt-dlp")
	if err != nil {
		return "", fmt.Errorf("yt-dlp not found in PATH")
	}
	return path, nil
}

// ytDownloadDir returns the directory where YouTube downloads are stored.
// Defaults to <MusicFolder>/YouTube Downloads.
func ytDownloadDir() string {
	if conf.Server.YtDownloadFolder != "" {
		return conf.Server.YtDownloadFolder
	}
	return filepath.Join(conf.Server.MusicFolder, "YouTube Downloads")
}

func strField(m map[string]interface{}, key string) string {
	if v, ok := m[key]; ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}
