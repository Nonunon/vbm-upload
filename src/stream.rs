use aws_sdk_s3::primitives::ByteStream;
use axum::body::Bytes;
use extend::ext;
use futures_core::Stream;

use crate::error::VbmError;

#[ext]
pub impl ByteStream {
    fn into_stream(self) -> impl Stream<Item = Result<Bytes, VbmError>> {
        futures_util::stream::try_unfold(self, async |mut stream| {
            Ok(stream.try_next().await?.map(|v| (v, stream)))
        })
    }
}
