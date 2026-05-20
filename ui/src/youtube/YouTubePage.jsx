import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  Card,
  CardContent,
  CardMedia,
  Grid,
  IconButton,
  InputAdornment,
  LinearProgress,
  List,
  ListItem,
  ListItemText,
  ListItemSecondaryAction,
  Paper,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
  CircularProgress,
  Chip,
  Divider,
} from '@material-ui/core'
import { makeStyles } from '@material-ui/core/styles'
import SearchIcon from '@material-ui/icons/Search'
import GetAppIcon from '@material-ui/icons/GetApp'
import PlaylistPlayIcon from '@material-ui/icons/PlaylistPlay'
import CheckCircleIcon from '@material-ui/icons/CheckCircle'
import ErrorIcon from '@material-ui/icons/Error'
import HourglassEmptyIcon from '@material-ui/icons/HourglassEmpty'
import { Title, useTranslate, useNotify } from 'react-admin'
import { httpClient } from '../dataProvider'
import { REST_URL } from '../consts'

const useStyles = makeStyles((theme) => ({
  root: {
    marginTop: '1em',
    padding: theme.spacing(2),
  },
  searchRow: {
    display: 'flex',
    gap: theme.spacing(2),
    marginBottom: theme.spacing(2),
    alignItems: 'flex-start',
    flexWrap: 'wrap',
  },
  searchField: {
    flexGrow: 1,
    minWidth: 240,
  },
  playlistField: {
    flexGrow: 2,
    minWidth: 300,
  },
  resultGrid: {
    marginTop: theme.spacing(1),
  },
  resultCard: {
    display: 'flex',
    alignItems: 'center',
    padding: theme.spacing(1),
    gap: theme.spacing(1.5),
  },
  thumbnail: {
    width: 120,
    height: 68,
    borderRadius: 4,
    flexShrink: 0,
    objectFit: 'cover',
    background: '#222',
  },
  cardInfo: {
    flexGrow: 1,
    overflow: 'hidden',
  },
  title: {
    fontWeight: 600,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  meta: {
    color: theme.palette.text.secondary,
    fontSize: '0.8rem',
  },
  downloadBtn: {
    flexShrink: 0,
  },
  jobList: {
    marginTop: theme.spacing(2),
  },
  jobChip: {
    marginRight: theme.spacing(1),
  },
  progress: {
    marginTop: theme.spacing(0.5),
  },
  noResults: {
    padding: theme.spacing(4),
    textAlign: 'center',
    color: theme.palette.text.secondary,
  },
  tabPanel: {
    paddingTop: theme.spacing(2),
  },
  playlistDownloadRow: {
    display: 'flex',
    gap: theme.spacing(1),
    alignItems: 'center',
    marginBottom: theme.spacing(2),
  },
}))

function formatDuration(seconds) {
  if (!seconds) return ''
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function formatViews(n) {
  if (!n) return ''
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M views`
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}K views`
  return `${n} views`
}

function StatusIcon({ status }) {
  switch (status) {
    case 'completed':
      return <CheckCircleIcon style={{ color: 'green' }} />
    case 'failed':
      return <ErrorIcon color="error" />
    case 'downloading':
      return <CircularProgress size={18} />
    default:
      return <HourglassEmptyIcon color="disabled" />
  }
}

const POLL_INTERVAL = 3000

export default function YouTubePage() {
  const classes = useStyles()
  const translate = useTranslate()
  const notify = useNotify()

  const [tab, setTab] = useState(0)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState([])
  const [playlistURL, setPlaylistURL] = useState('')
  const [jobs, setJobs] = useState([])
  const pollRef = useRef(null)

  const apiBase = `${REST_URL}/youtube`

  const fetchJobs = useCallback(async () => {
    try {
      const { json } = await httpClient(`${apiBase}/jobs`)
      if (Array.isArray(json)) {
        setJobs(json.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)))
      }
    } catch (e) {
      // ignore polling errors silently
    }
  }, [apiBase])

  useEffect(() => {
    fetchJobs()
    pollRef.current = setInterval(fetchJobs, POLL_INTERVAL)
    return () => clearInterval(pollRef.current)
  }, [fetchJobs])

  const handleSearch = async (e) => {
    e?.preventDefault()
    if (!query.trim()) return
    setSearching(true)
    setResults([])
    try {
      const { json } = await httpClient(
        `${apiBase}/search?q=${encodeURIComponent(query)}&count=20`,
      )
      setResults(Array.isArray(json) ? json : [])
    } catch (err) {
      notify('YouTube search failed: ' + (err?.message || 'unknown error'), 'warning')
    } finally {
      setSearching(false)
    }
  }

  const handleDownload = async (url, title) => {
    try {
      await httpClient(`${apiBase}/download`, {
        method: 'POST',
        body: JSON.stringify({ url, title }),
      })
      notify(`Download started: ${title}`, 'info')
      fetchJobs()
    } catch (err) {
      notify('Failed to start download: ' + (err?.message || 'unknown error'), 'warning')
    }
  }

  const handlePlaylistDownload = async () => {
    if (!playlistURL.trim()) return
    await handleDownload(playlistURL.trim(), 'Playlist')
    setPlaylistURL('')
    setTab(1)
  }

  return (
    <Card className={classes.root}>
      <Title title="Navidrome - YouTube Music" />
      <Typography variant="h5" gutterBottom>
        YouTube Music
      </Typography>
      <Typography variant="body2" color="textSecondary" gutterBottom>
        Search and download music from YouTube. All requests are proxied through the server — no VPN needed.
      </Typography>

      <Tabs value={tab} onChange={(_, v) => setTab(v)} indicatorColor="primary">
        <Tab label="Search" />
        <Tab label={`Downloads${jobs.length ? ` (${jobs.length})` : ''}`} />
        <Tab label="Playlist URL" />
      </Tabs>

      {tab === 0 && (
        <div className={classes.tabPanel}>
          <form onSubmit={handleSearch} className={classes.searchRow}>
            <TextField
              className={classes.searchField}
              label="Search YouTube"
              variant="outlined"
              size="small"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              InputProps={{
                endAdornment: (
                  <InputAdornment position="end">
                    <IconButton type="submit" size="small" disabled={searching}>
                      {searching ? <CircularProgress size={18} /> : <SearchIcon />}
                    </IconButton>
                  </InputAdornment>
                ),
              }}
              placeholder="Artist, song, album..."
            />
          </form>

          {searching && <LinearProgress />}

          {!searching && results.length === 0 && query && (
            <Typography className={classes.noResults}>No results found</Typography>
          )}

          <Grid container spacing={1} className={classes.resultGrid}>
            {results.map((r) => (
              <Grid item xs={12} key={r.id || r.webpage_url}>
                <Paper variant="outlined">
                  <div className={classes.resultCard}>
                    {r.thumbnail ? (
                      <img
                        src={r.thumbnail}
                        alt={r.title}
                        className={classes.thumbnail}
                      />
                    ) : (
                      <div className={classes.thumbnail} />
                    )}
                    <div className={classes.cardInfo}>
                      <Typography className={classes.title} title={r.title}>
                        {r.title}
                      </Typography>
                      <Typography className={classes.meta}>
                        {[r.uploader, formatDuration(r.duration), formatViews(r.view_count)]
                          .filter(Boolean)
                          .join(' · ')}
                      </Typography>
                    </div>
                    <Tooltip title="Download as MP3">
                      <IconButton
                        className={classes.downloadBtn}
                        onClick={() => handleDownload(r.webpage_url, r.title)}
                        size="small"
                        color="primary"
                      >
                        <GetAppIcon />
                      </IconButton>
                    </Tooltip>
                  </div>
                </Paper>
              </Grid>
            ))}
          </Grid>
        </div>
      )}

      {tab === 1 && (
        <div className={classes.tabPanel}>
          <Typography variant="body2" color="textSecondary" gutterBottom>
            Downloads are saved to the configured YouTube folder inside your music library and will appear in Navidrome after the next scan.
          </Typography>
          {jobs.length === 0 ? (
            <Typography className={classes.noResults}>No downloads yet</Typography>
          ) : (
            <List dense>
              {jobs.map((job) => (
                <React.Fragment key={job.id}>
                  <ListItem alignItems="flex-start">
                    <ListItemText
                      primary={
                        <span>
                          <Chip
                            className={classes.jobChip}
                            size="small"
                            label={job.status}
                            color={
                              job.status === 'completed'
                                ? 'primary'
                                : job.status === 'failed'
                                ? 'secondary'
                                : 'default'
                            }
                          />
                          {job.title || job.url}
                        </span>
                      }
                      secondary={
                        <>
                          <Typography
                            component="span"
                            variant="body2"
                            color="textSecondary"
                            style={{ display: 'block', wordBreak: 'break-all' }}
                          >
                            {job.url}
                          </Typography>
                          {job.progress && (
                            <Typography
                              component="span"
                              variant="caption"
                              style={{ display: 'block', marginTop: 2 }}
                            >
                              {job.progress}
                            </Typography>
                          )}
                          {job.status === 'downloading' && (
                            <LinearProgress className={classes.progress} />
                          )}
                        </>
                      }
                    />
                    <ListItemSecondaryAction>
                      <StatusIcon status={job.status} />
                    </ListItemSecondaryAction>
                  </ListItem>
                  <Divider component="li" />
                </React.Fragment>
              ))}
            </List>
          )}
        </div>
      )}

      {tab === 2 && (
        <div className={classes.tabPanel}>
          <Typography variant="body2" color="textSecondary" gutterBottom>
            Paste a YouTube playlist or video URL to download it entirely. All tracks are saved as MP3 with metadata.
          </Typography>
          <div className={classes.playlistDownloadRow}>
            <TextField
              className={classes.playlistField}
              label="YouTube URL (video or playlist)"
              variant="outlined"
              size="small"
              value={playlistURL}
              onChange={(e) => setPlaylistURL(e.target.value)}
              placeholder="https://www.youtube.com/playlist?list=..."
              onKeyDown={(e) => e.key === 'Enter' && handlePlaylistDownload()}
            />
            <Tooltip title="Download playlist / video">
              <span>
                <IconButton
                  color="primary"
                  onClick={handlePlaylistDownload}
                  disabled={!playlistURL.trim()}
                >
                  <PlaylistPlayIcon />
                </IconButton>
              </span>
            </Tooltip>
          </div>
        </div>
      )}
    </Card>
  )
}
