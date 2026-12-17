---
title: Quick start
---


### Getting started

## Installation


```
npm install @hms-dbmi/vizarr
```

## Basic Usage

```
import VizarrViewer from '@hms-dbmi/vizarr'

function App() {

const sources = ["https://uk1s3.embassy.ebi.ac.uk/idr/zarr/v0.5/idr0062A/6001240_labels.zarr"]

return(
  <VizarrViewer
    sources={sources}
    viewState={viewState}
/>
)
}


```

## Source loading errors

An individual source failure is reported as a notification instead of replacing the
viewer. Other loaded sources and viewer controls remain available. Failed-source
notifications are not persistent recovery controls; Retry and Remove are not available
yet.

## Scale bar

When an image provides physical pixel sizes, the scale bar follows the viewer's
bottom-right corner as the viewer resizes.

## Downloading the current view

Use **Download current view (PNG)** below **Fit image to view** to save the rendered
view with its current zoom, channels, and contrast. The PNG includes canvas overlays,
such as the scale bar, but not the viewer controls. It does not contain the original
OME-Zarr data.
