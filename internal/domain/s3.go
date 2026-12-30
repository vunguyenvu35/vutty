package domain

import "time"

// S3ObjectInfo is what the Properties dialog of an object in an S3 storage shows.
type S3ObjectInfo struct {
	Path         string            `json:"path"`
	Size         int64             `json:"size"`
	ModTime      time.Time         `json:"mod_time"`
	ETag         string            `json:"etag"`
	ContentType  string            `json:"content_type"`
	CacheControl string            `json:"cache_control"`
	Class        string            `json:"class"`
	VersionID    string            `json:"version_id,omitempty"`
	Metadata     map[string]string `json:"metadata"` // the user's own x-amz-meta-* headers, without the prefix
	Tags         map[string]string `json:"tags"`
}

// S3ObjectEdit is what can be changed of an object: its headers, its own metadata and its tags. The object is copied onto
// itself with the new headers, so its content stays the same.
type S3ObjectEdit struct {
	ContentType  string            `json:"content_type"`
	CacheControl string            `json:"cache_control"`
	Metadata     map[string]string `json:"metadata"`
	Tags         map[string]string `json:"tags"`
}

// S3Version is one version of an object in a bucket that keeps versions. A delete marker is the "version" a delete leaves.
type S3Version struct {
	VersionID    string    `json:"version_id"`
	Size         int64     `json:"size"`
	ModTime      time.Time `json:"mod_time"`
	ETag         string    `json:"etag"`
	IsLatest     bool      `json:"is_latest"`
	DeleteMarker bool      `json:"delete_marker"`
}

// S3BucketInfo is what the bucket dialog shows: where it is, whether it keeps versions, and its rules as JSON or XML text
// ("" when the bucket has none, or when the key may not read them).
type S3BucketInfo struct {
	Name       string `json:"name"`
	Region     string `json:"region"`
	Versioning string `json:"versioning"` // "", Enabled or Suspended
	Policy     string `json:"policy"`
	Public     bool   `json:"public"` // the policy lets anyone (Principal "*") read or write
	Lifecycle  string `json:"lifecycle"`
	CORS       string `json:"cors"`
	Objects    int64  `json:"objects"` // -1 when not counted
}
