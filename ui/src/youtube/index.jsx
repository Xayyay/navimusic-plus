import React from 'react'
import YouTubePage from './YouTubePage'
import DynamicMenuIcon from '../layout/DynamicMenuIcon'
import YouTubeIcon from '@material-ui/icons/YouTube'

const YouTubeList = () => <YouTubePage />

const YouTubeMenuIcon = (
  <DynamicMenuIcon path={'youtube'} icon={YouTubeIcon} activeIcon={YouTubeIcon} />
)

const youtube = {
  list: YouTubeList,
  icon: YouTubeMenuIcon,
}

export default youtube
